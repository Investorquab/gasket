// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {EIP712} from "@openzeppelin/contracts/utils/cryptography/EIP712.sol";
import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import {MerkleProof} from "@openzeppelin/contracts/utils/cryptography/MerkleProof.sol";

import {ISponsor, ISponsorRegistry, PaymentContext, Call} from "./interfaces/ISponsor.sol";
import {Reason, AccessMode, Voucher} from "./GasketTypes.sol";

/// @title GasketSponsor
/// @notice A Pharos sponsor that pays gas only for the calls it means to, and never lets one
///         account spend another's budget. Rules run in a fixed order; the first refusal wins.
///
///   R1 call allowlist     (target, selector) pairs; value must be 0 unless allowed; exactly one call
///   R2 gas and fee caps   global caps, plus an optional tighter gas cap per (target, selector)
///   R3 budget buckets     each account draws from its own bucket (or a shared group bucket),
///                         reset every period; one bucket can never reach another
///   R4 rate limit         at most N sponsored calls per window, and a minimum gap between calls
///   R5 vouchers           optional EIP-712 voucher in payerData, bound to the exact call (EOA signer; no external calls)
///   R6 Merkle allowlist   optional proof of the sender's address in payerData
///   R7 revert strikes     a sponsored call that the target never acknowledged (it reverted) counts as a
///                         strike; after maxStrikes the account cools off. Needs a GasketAware target.
///   R8 circuit breaker    a per-period cap on total spend, and a floor on the locked balance
///   R9 owner controls     pause, two-step ownership, separate voucher-signer and bucket-manager roles
///
/// @dev Refusals are computed only from state written on approval, so the contract behaves the same
///      whether or not Pharos keeps the writes of a refused request.
contract GasketSponsor is ISponsor, EIP712 {
    // ---------------------------------------------------------------------------------------------
    // Types
    // ---------------------------------------------------------------------------------------------

    struct CallRule {
        bool allowed;
        bool allowValue;
        uint64 maxGasLimit; // 0 = use the global cap only
    }

    struct Bucket {
        uint128 budgetPerPeriod; // wei of upfront reservation (gasLimit * maxFeePerGas) per period
        uint128 spent; //           wei reserved so far in `period`
        uint64 period; //           the period `spent` belongs to
    }

    struct AccountState {
        uint32 bucketId; //       0 = use defaultBucketId
        uint32 windowCount; //    sponsored calls in the current rate window
        uint64 windowStart; //    epoch the current rate window started in
        uint64 lastSponsoredAt; // epoch of the last approval
        uint8 strikes; //         unacknowledged sponsored calls (R7)
        bool pending; //          the last approval has not been acknowledged by the target yet (R7)
    }

    struct Config {
        uint64 periodSeconds; //    retained for ABI/config compatibility; the active period is the owner-bumped epoch (R3, R8)
        uint64 maxGasLimit; //      global gas cap (R2)
        uint128 maxFeePerGas; //    global fee cap (R2)
        uint32 maxCallsPerWindow; // 0 = no rate limit (R4)
        uint64 windowSeconds; //    rate window length, in epochs (R4)
        uint64 cooldownSeconds; //  minimum epochs between sponsored calls, 0 = none (R4)
        uint8 maxStrikes; //        0 = revert strikes off (R7)
        uint64 strikeCooldown; //   epochs a striked-out account waits (R7)
        uint128 globalCapPerPeriod; // 0 = no global cap (R8)
        uint128 minLockedBalance; //   keep at least this much locked after the reservation (R8)
    }

    // ---------------------------------------------------------------------------------------------
    // Storage
    // ---------------------------------------------------------------------------------------------

    bytes32 public constant VOUCHER_TYPEHASH = keccak256(
        "Voucher(address sender,address target,bytes4 selector,bytes32 dataHash,uint64 maxGasLimit,uint128 maxFeePerGas,uint64 expiryEpoch,uint256 nonce)"
    );

    ISponsorRegistry public immutable registry;

    address public owner;
    address public pendingOwner;
    address public bucketManager;
    address public voucherSigner;
    bool public paused;

    Config public config;
    AccessMode public accessMode;
    bytes32 public merkleRoot;
    uint32 public defaultBucketId; // 0 = accounts without a bucket are refused

    uint64 public currentEpoch; // owner-bumped period marker; willPay never reads the block clock

    uint256 private constant GLOBAL_SHARDS = 8;
    mapping(uint256 shard => uint128 spent) public globalSpentShard; // R8 circuit breaker, sharded to avoid a hot slot
    mapping(uint256 shard => uint64 epoch) public globalPeriodShard;

    mapping(address target => mapping(bytes4 selector => CallRule)) public callRules;
    mapping(uint32 bucketId => Bucket) public buckets;
    mapping(address account => AccountState) public accounts;
    mapping(address target => bool) public ackTargets; // targets allowed to acknowledge (R7)
    mapping(address signer => mapping(uint256 nonce => bool)) public voucherUsed; // used or revoked

    // ---------------------------------------------------------------------------------------------
    // Events and errors
    // ---------------------------------------------------------------------------------------------

    event Sponsored(
        address indexed sender, address indexed target, bytes4 selector, uint32 indexed bucketId, uint256 reserved
    );
    event Refused(address indexed sender, Reason reason);
    event Acknowledged(address indexed account, address indexed target);
    event Struck(address indexed account, uint8 strikes);
    event CallRuleSet(address indexed target, bytes4 indexed selector, bool allowed, bool allowValue, uint64 maxGasLimit);
    event BucketSet(uint32 indexed bucketId, uint128 budgetPerPeriod);
    event AccountBucketSet(address indexed account, uint32 indexed bucketId);
    event DefaultBucketSet(uint32 bucketId);
    event ConfigSet(Config config);
    event EpochSet(uint64 epoch);
    event AccessModeSet(AccessMode mode, bytes32 merkleRoot);
    event AckTargetSet(address indexed target, bool allowed);
    event VoucherSignerSet(address indexed signer);
    event VoucherRevoked(address indexed signer, uint256 nonce);
    event BucketManagerSet(address indexed manager);
    event PausedSet(bool paused);
    event OwnershipTransferStarted(address indexed from, address indexed to);
    event OwnershipTransferred(address indexed from, address indexed to);
    event Funded(address indexed from, uint256 amount);

    error NotOwner();
    error NotBucketManager();
    error NotPendingOwner();
    error NotAckTarget();
    error ZeroAddress();
    error BadConfig();
    error BadBucket();
    error TransferFailed();

    modifier onlyOwner() {
        if (msg.sender != owner) revert NotOwner();
        _;
    }

    modifier onlyBucketManager() {
        if (msg.sender != bucketManager && msg.sender != owner) revert NotBucketManager();
        _;
    }

    constructor(address registry_, address owner_, Config memory config_) EIP712("Gasket", "1") {
        if (registry_ == address(0) || owner_ == address(0)) revert ZeroAddress();
        registry = ISponsorRegistry(registry_);
        owner = owner_;
        bucketManager = owner_;
        currentEpoch = 1; // 1-based so a real approval's lastSponsoredAt (>= 1) is never the "never sponsored" 0
        _setConfig(config_);
        emit OwnershipTransferred(address(0), owner_);
        emit EpochSet(1);
    }

    // ---------------------------------------------------------------------------------------------
    // The sponsor hook
    // ---------------------------------------------------------------------------------------------

    /// @inheritdoc ISponsor
    /// @dev The protocol calls this as the sender. A sender may also call it directly in a normal
    ///      transaction; that path runs the same rules and can only use the sender's own bucket.
    function willPay(PaymentContext calldata ctx) external override returns (bool) {
        (Reason reason, uint256 cost, uint32 bucketId) = _evaluate(ctx, msg.sender);
        if (reason != Reason.OK) {
            emit Refused(ctx.sender, reason);
            return false;
        }
        _commit(ctx, cost, bucketId);
        return true;
    }

    /// @notice What `willPay` would answer for this context if the sender sent it now. Writes nothing.
    /// @return approved true if every rule passes
    /// @return reason   the first rule that refused, or OK
    /// @return reserved the upfront reservation (gasLimit * maxFeePerGas) that would be charged
    function previewWillPay(PaymentContext calldata ctx)
        external
        view
        returns (bool approved, Reason reason, uint256 reserved)
    {
        (reason, reserved,) = _evaluate(ctx, ctx.sender);
        // The locked-balance floor is checked here, off the node's validation path, so willPay itself makes no
        // external call. The node independently refuses a sponsor sitting below its water level.
        if (reason == Reason.OK) {
            Config memory cfg = config;
            if (registry.lockedBalanceOf(address(this)) < reserved + cfg.minLockedBalance) {
                reason = Reason.LOW_BALANCE;
            }
        }
        approved = reason == Reason.OK;
    }

    /// @notice Called by a GasketAware target at the end of a successful sponsored call (R7).
    /// @dev If the call reverts, this never runs, so the account's `pending` flag stays set and the
    ///      next request counts a strike. Acknowledging an account with nothing pending is a no-op.
    function ack(address account) external {
        if (!ackTargets[msg.sender]) revert NotAckTarget();
        AccountState storage a = accounts[account];
        if (a.pending) {
            a.pending = false;
            emit Acknowledged(account, msg.sender);
        }
    }

    // ---------------------------------------------------------------------------------------------
    // Rule evaluation (no writes)
    // ---------------------------------------------------------------------------------------------

    function _evaluate(PaymentContext calldata ctx, address caller)
        internal
        view
        returns (Reason, uint256 cost, uint32 bucketId)
    {
        if (paused) return (Reason.PAUSED, 0, 0);
        if (caller != ctx.sender) return (Reason.WRONG_CALLER, 0, 0);
        if (ctx.chainId != block.chainid) return (Reason.WRONG_CHAIN, 0, 0);
        if (ctx.calls.length != 1) return (Reason.BAD_CALL_COUNT, 0, 0);

        Call calldata c = ctx.calls[0];
        bytes4 selector = c.data.length >= 4 ? bytes4(c.data[:4]) : bytes4(0);
        Config memory cfg = config;

        // R1 call allowlist
        CallRule memory rule = callRules[c.to][selector];
        if (!rule.allowed) return (Reason.TARGET_NOT_ALLOWED, 0, 0);
        if (c.value != 0 && !rule.allowValue) return (Reason.VALUE_NOT_ALLOWED, 0, 0);

        // R2 gas and fee caps
        if (ctx.gasLimit > cfg.maxGasLimit) return (Reason.GAS_LIMIT_TOO_HIGH, 0, 0);
        if (rule.maxGasLimit != 0 && ctx.gasLimit > rule.maxGasLimit) return (Reason.GAS_LIMIT_TOO_HIGH, 0, 0);
        if (ctx.maxFeePerGas > cfg.maxFeePerGas) return (Reason.FEE_TOO_HIGH, 0, 0);

        // cost is uint256, so the multiply never overflows. Any cost at or above 2**128 is refused by the
        // bucket check below (budgetPerPeriod is uint128), so the uint128 casts in _commit are always exact.
        cost = ctx.gasLimit * ctx.maxFeePerGas;

        AccountState memory a = accounts[ctx.sender];

        // R7 revert strikes: an unacknowledged previous approval is a strike.
        if (cfg.maxStrikes != 0) {
            uint256 effective = uint256(a.strikes) + (a.pending ? 1 : 0);
            if (effective >= cfg.maxStrikes && currentEpoch < uint256(a.lastSponsoredAt) + cfg.strikeCooldown) {
                return (Reason.STRIKED_OUT, 0, 0);
            }
        }

        // R4 rate limit and cooldown (epoch-based; no clock reads)
        if (cfg.cooldownSeconds != 0 && a.lastSponsoredAt != 0) {
            if (currentEpoch < uint256(a.lastSponsoredAt) + cfg.cooldownSeconds) return (Reason.COOLDOWN, 0, 0);
        }
        if (cfg.maxCallsPerWindow != 0) {
            bool sameWindow = currentEpoch < uint256(a.windowStart) + cfg.windowSeconds;
            if (sameWindow && a.windowCount >= cfg.maxCallsPerWindow) return (Reason.RATE_LIMITED, 0, 0);
        }

        // R5 / R6 access
        if (accessMode == AccessMode.VOUCHER) {
            Reason vr = _checkVoucher(ctx, c, selector);
            if (vr != Reason.OK) return (vr, 0, 0);
        } else if (accessMode == AccessMode.MERKLE) {
            if (!_checkMerkle(ctx)) return (Reason.NOT_ON_ALLOWLIST, 0, 0);
        }

        // R3 budget bucket
        bucketId = a.bucketId != 0 ? a.bucketId : defaultBucketId;
        if (bucketId == 0) return (Reason.NO_BUCKET, 0, 0);
        Bucket memory b = buckets[bucketId];
        uint256 spent = b.period == currentEpoch ? b.spent : 0;
        if (spent + cost > b.budgetPerPeriod) return (Reason.BUCKET_EMPTY, 0, 0);

        // R8 circuit breaker: a per-shard slice of the global cap, so senders in different shards never write
        // the same slot. The locked-balance floor is not checked here (it would be an external call); the node
        // enforces its own water level, and previewWillPay surfaces the floor off the validation path.
        if (cfg.globalCapPerPeriod != 0) {
            uint256 shard = uint256(uint160(ctx.sender)) % GLOBAL_SHARDS;
            uint256 shardCap = uint256(cfg.globalCapPerPeriod) / GLOBAL_SHARDS;
            uint256 gSpent = globalPeriodShard[shard] == currentEpoch ? globalSpentShard[shard] : 0;
            if (gSpent + cost > shardCap) return (Reason.GLOBAL_CAP, 0, 0);
        }

        return (Reason.OK, cost, bucketId);
    }

    function _checkVoucher(PaymentContext calldata ctx, Call calldata c, bytes4 selector)
        internal
        view
        returns (Reason)
    {
        if (ctx.payerData.length < 320) return Reason.VOUCHER_MISSING;
        // Inline decode, no external `this.` call. Malformed-but-long payerData reverts here, which the
        // protocol treats as a refusal; the length guard above screens the common empty or short case.
        (Voucher memory v, bytes memory sig) = abi.decode(ctx.payerData, (Voucher, bytes));
        address signer = voucherSigner;
        if (signer == address(0)) return Reason.VOUCHER_INVALID;
        if (v.sender != ctx.sender || v.target != c.to || v.selector != selector) return Reason.VOUCHER_INVALID;
        if (v.dataHash != bytes32(0) && v.dataHash != keccak256(c.data)) return Reason.VOUCHER_INVALID;
        if (ctx.gasLimit > v.maxGasLimit || ctx.maxFeePerGas > v.maxFeePerGas) return Reason.VOUCHER_INVALID;
        if (currentEpoch > v.expiryEpoch) return Reason.VOUCHER_EXPIRED;
        if (voucherUsed[signer][v.nonce]) return Reason.VOUCHER_USED;
        // EOA signer only: ECDSA.tryRecover makes no external call (no ERC-1271 staticcall) and never reverts.
        (address recovered, ECDSA.RecoverError err,) = ECDSA.tryRecover(voucherDigest(v), sig);
        if (err != ECDSA.RecoverError.NoError || recovered != signer) return Reason.VOUCHER_INVALID;
        return Reason.OK;
    }

    function _checkMerkle(PaymentContext calldata ctx) internal view returns (bool) {
        if (merkleRoot == bytes32(0) || ctx.payerData.length < 64) return false;
        // Inline decode, no external `this.` call. Malformed-but-long payerData reverts here (a refusal).
        bytes32[] memory proof = abi.decode(ctx.payerData, (bytes32[]));
        bytes32 leaf = keccak256(bytes.concat(keccak256(abi.encode(ctx.sender))));
        return MerkleProof.verify(proof, merkleRoot, leaf);
    }

    // ---------------------------------------------------------------------------------------------
    // Applying an approval (writes)
    // ---------------------------------------------------------------------------------------------

    function _commit(PaymentContext calldata ctx, uint256 cost, uint32 bucketId) internal {
        Config memory cfg = config;
        uint64 period = currentEpoch;
        Call calldata c = ctx.calls[0];
        AccountState storage a = accounts[ctx.sender];

        // R3 bucket
        Bucket storage b = buckets[bucketId];
        if (b.period != period) {
            b.period = period;
            b.spent = 0;
        }
        b.spent += uint128(cost);

        // R8 global spend, written to this sender's shard only (no shared hot slot)
        if (cfg.globalCapPerPeriod != 0) {
            uint256 shard = uint256(uint160(ctx.sender)) % GLOBAL_SHARDS;
            if (globalPeriodShard[shard] != period) {
                globalPeriodShard[shard] = period;
                globalSpentShard[shard] = 0;
            }
            globalSpentShard[shard] += uint128(cost);
        }

        // R4 window (epoch-based)
        if (cfg.maxCallsPerWindow != 0) {
            if (currentEpoch >= uint256(a.windowStart) + cfg.windowSeconds) {
                a.windowStart = currentEpoch;
                a.windowCount = 0;
            }
            a.windowCount += 1;
        }

        // R7 strikes: fold the previous unacknowledged approval into the count, then mark this one pending.
        if (cfg.maxStrikes != 0) {
            uint256 effective = uint256(a.strikes) + (a.pending ? 1 : 0);
            if (effective >= cfg.maxStrikes) {
                effective = 0; // the cooldown has passed (evaluate checked it): start clean
            } else if (a.pending) {
                emit Struck(ctx.sender, uint8(effective));
            }
            a.strikes = uint8(effective);
            a.pending = ackTargets[c.to];
        }

        // R5 voucher nonce
        if (accessMode == AccessMode.VOUCHER) {
            (Voucher memory v,) = abi.decode(ctx.payerData, (Voucher, bytes));
            voucherUsed[voucherSigner][v.nonce] = true;
        }

        a.lastSponsoredAt = currentEpoch;
        bytes4 selector = c.data.length >= 4 ? bytes4(c.data[:4]) : bytes4(0);
        emit Sponsored(ctx.sender, c.to, selector, bucketId, cost);
    }

    // ---------------------------------------------------------------------------------------------
    // Helpers (public so off-chain tools build the exact same bytes)
    // ---------------------------------------------------------------------------------------------

    /// @notice The EIP-712 digest the voucher signer signs.
    function voucherDigest(Voucher memory v) public view returns (bytes32) {
        return _hashTypedDataV4(
            keccak256(
                abi.encode(
                    VOUCHER_TYPEHASH,
                    v.sender,
                    v.target,
                    v.selector,
                    v.dataHash,
                    v.maxGasLimit,
                    v.maxFeePerGas,
                    v.expiryEpoch,
                    v.nonce
                )
            )
        );
    }

    /// @notice payerData layout in VOUCHER mode: abi.encode(Voucher, bytes signature).
    function decodeVoucher(bytes calldata payerData) external pure returns (Voucher memory v, bytes memory sig) {
        (v, sig) = abi.decode(payerData, (Voucher, bytes));
    }

    /// @notice payerData layout in MERKLE mode: abi.encode(bytes32[] proof).
    function decodeProof(bytes calldata payerData) external pure returns (bytes32[] memory proof) {
        proof = abi.decode(payerData, (bytes32[]));
    }

    /// @notice How much of this period's budget an account has left, in wei of reservation.
    function remainingBudget(address account) external view returns (uint256) {
        uint32 id = accounts[account].bucketId != 0 ? accounts[account].bucketId : defaultBucketId;
        if (id == 0) return 0;
        Bucket memory b = buckets[id];
        uint256 spent = b.period == currentEpoch ? b.spent : 0;
        return spent >= b.budgetPerPeriod ? 0 : b.budgetPerPeriod - spent;
    }

    /// @notice The bucket an account draws from (0 = none).
    function bucketOf(address account) external view returns (uint32) {
        uint32 id = accounts[account].bucketId;
        return id != 0 ? id : defaultBucketId;
    }

    /// @notice The gas price cap the registry holds for this sponsor (kept equal to `config.maxFeePerGas`).
    function registryMaxGasPrice() external view returns (uint256) {
        return registry.maxGasPriceOf(address(this));
    }

    /// @notice This sponsor's balance locked in the SponsorRegistry.
    function lockedBalance() external view returns (uint256) {
        return registry.lockedBalanceOf(address(this));
    }

    // ---------------------------------------------------------------------------------------------
    // Administration
    // ---------------------------------------------------------------------------------------------

    function setConfig(Config calldata cfg) external onlyOwner {
        _setConfig(cfg);
    }

    /// @dev Also sets this sponsor's gas price cap in the registry to `maxFeePerGas`, so R2 and the node's
    ///      check use one number. Without it the registry cap stays 0 and the node refuses every request.
    function _setConfig(Config memory cfg) internal {
        if (cfg.periodSeconds == 0 || cfg.maxGasLimit == 0 || cfg.maxFeePerGas == 0) revert BadConfig();
        if (cfg.maxCallsPerWindow != 0 && cfg.windowSeconds == 0) revert BadConfig();
        // Strikes with a zero cooldown never engage (the STRIKED_OUT gate compares against lastSponsoredAt +
        // strikeCooldown), so reject that combination instead of shipping a rule that looks on but does nothing.
        if (cfg.maxStrikes != 0 && cfg.strikeCooldown == 0) revert BadConfig();
        config = cfg;
        registry.setMaxGasPrice(cfg.maxFeePerGas);
        emit ConfigSet(cfg);
    }

    /// @notice Advance the period marker. willPay reads `currentEpoch` instead of the block clock, so the owner
    ///         (or a keeper) bumps it to roll budgets, rate windows and strike cooldowns forward.
    function bumpEpoch() external onlyOwner {
        unchecked {
            currentEpoch += 1;
        }
        emit EpochSet(currentEpoch);
    }

    /// @notice Set the period marker directly. Use monotonically so past windows and cooldowns stay in the past.
    function setEpoch(uint64 epoch) external onlyOwner {
        currentEpoch = epoch;
        emit EpochSet(epoch);
    }

    function setCallRule(address target, bytes4 selector, bool allowed, bool allowValue, uint64 maxGasLimit)
        external
        onlyOwner
    {
        if (target == address(0)) revert ZeroAddress();
        callRules[target][selector] = CallRule(allowed, allowValue, maxGasLimit);
        emit CallRuleSet(target, selector, allowed, allowValue, maxGasLimit);
    }

    function setBucket(uint32 bucketId, uint128 budgetPerPeriod) external onlyBucketManager {
        if (bucketId == 0) revert BadBucket();
        buckets[bucketId].budgetPerPeriod = budgetPerPeriod;
        emit BucketSet(bucketId, budgetPerPeriod);
    }

    function assignBucket(address[] calldata accounts_, uint32 bucketId) external onlyBucketManager {
        for (uint256 i; i < accounts_.length; ++i) {
            accounts[accounts_[i]].bucketId = bucketId;
            emit AccountBucketSet(accounts_[i], bucketId);
        }
    }

    function setDefaultBucket(uint32 bucketId) external onlyOwner {
        defaultBucketId = bucketId;
        emit DefaultBucketSet(bucketId);
    }

    function setAccessMode(AccessMode mode, bytes32 root) external onlyOwner {
        accessMode = mode;
        merkleRoot = root;
        emit AccessModeSet(mode, root);
    }

    function setAckTarget(address target, bool allowed) external onlyOwner {
        ackTargets[target] = allowed;
        emit AckTargetSet(target, allowed);
    }

    function setVoucherSigner(address signer) external onlyOwner {
        voucherSigner = signer;
        emit VoucherSignerSet(signer);
    }

    /// @notice Revoke a voucher nonce before it is used. Callable by the voucher signer or the owner.
    function revokeVoucher(uint256 nonce) external {
        if (msg.sender != voucherSigner && msg.sender != owner) revert NotOwner();
        voucherUsed[voucherSigner][nonce] = true;
        emit VoucherRevoked(voucherSigner, nonce);
    }

    function setBucketManager(address manager) external onlyOwner {
        bucketManager = manager;
        emit BucketManagerSet(manager);
    }

    function setPaused(bool p) external onlyOwner {
        paused = p;
        emit PausedSet(p);
    }

    function transferOwnership(address to) external onlyOwner {
        if (to == address(0)) revert ZeroAddress();
        pendingOwner = to;
        emit OwnershipTransferStarted(owner, to);
    }

    function acceptOwnership() external {
        if (msg.sender != pendingOwner) revert NotPendingOwner();
        emit OwnershipTransferred(owner, msg.sender);
        owner = msg.sender;
        pendingOwner = address(0);
    }

    // ---------------------------------------------------------------------------------------------
    // Funding
    // ---------------------------------------------------------------------------------------------

    /// @notice Lock PHRS in the SponsorRegistry for this sponsor. Anyone may top it up.
    function fund() external payable {
        registry.lockFor{value: msg.value}(address(this));
        emit Funded(msg.sender, msg.value);
    }

    /// @notice Ask the registry to release `amount`. Semantics follow the registry (unverified, see docs).
    function requestWithdraw(uint256 amount) external onlyOwner {
        registry.withdraw(amount);
    }

    /// @notice Claim released funds from the registry and send this contract's balance to `to`.
    function claimWithdraw(address payable to) external onlyOwner {
        if (to == address(0)) revert ZeroAddress();
        registry.claim();
        (bool ok,) = to.call{value: address(this).balance}("");
        if (!ok) revert TransferFailed();
    }

    receive() external payable {}
}
