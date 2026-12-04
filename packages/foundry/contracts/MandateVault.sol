// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

interface IVaultToken {
    function balanceOf(address account) external view returns (uint256);
    function approve(address spender, uint256 amount) external returns (bool);
    function transfer(address recipient, uint256 amount) external returns (bool);
    function transferFrom(address sender, address recipient, uint256 amount) external returns (bool);
}

interface ILiquidityPositionNft {
    function ownerOf(uint256 serial) external view returns (address);
    function transferFrom(address sender, address recipient, uint256 serial) external;
}

interface ISaucerSwapPositionManager {
    struct Position {
        address token0;
        address token1;
        uint24 fee;
        int24 tickLower;
        int24 tickUpper;
        uint128 liquidity;
        uint256 feeGrowthInside0LastX128;
        uint256 feeGrowthInside1LastX128;
        uint128 tokensOwed0;
        uint128 tokensOwed1;
    }

    struct MintParams {
        address token0;
        address token1;
        uint24 fee;
        int24 tickLower;
        int24 tickUpper;
        uint256 amount0Desired;
        uint256 amount1Desired;
        uint256 amount0Min;
        uint256 amount1Min;
        address recipient;
        uint256 deadline;
    }

    struct DecreaseLiquidityParams {
        uint256 tokenSN;
        uint128 liquidity;
        uint256 amount0Min;
        uint256 amount1Min;
        uint256 deadline;
    }

    struct CollectParams {
        uint256 tokenSN;
        address recipient;
        uint128 amount0Max;
        uint128 amount1Max;
    }

    function positions(uint256 serial) external view returns (Position memory);
    function mint(MintParams calldata params)
        external
        payable
        returns (uint256 serial, uint128 liquidity, uint256 amount0, uint256 amount1);
    function decreaseLiquidity(DecreaseLiquidityParams calldata params) external payable returns (uint256, uint256);
    function collect(CollectParams calldata params) external payable returns (uint256, uint256);
    function refundETH() external payable;
    function multicall(bytes[] calldata calls) external payable returns (bytes[] memory results);
}

interface IHtsAssociation {
    function associateToken(address account, address token) external returns (int64);
}

interface IHeartbeatScheduler {
    function hasScheduleCapacity(uint256 expirySecond, uint256 gasLimit) external view returns (bool);
    function scheduleCall(address target, uint256 expirySecond, uint256 gasLimit, uint64 value, bytes calldata data)
        external
        returns (int64, address);
}

/// @notice Custody and exact action authorization for one SaucerSwap V2 pair and fee tier.
contract MandateVault {
    struct MintTerms {
        int24 tickLower;
        int24 tickUpper;
        uint256 amount0Desired;
        uint256 amount1Desired;
        uint256 amount0Min;
        uint256 amount1Min;
        uint256 maxHbarFee;
        uint256 deadline;
    }

    struct ReductionTerms {
        uint256 serial;
        uint128 liquidity;
        uint256 amount0Min;
        uint256 amount1Min;
        uint256 deadline;
    }

    struct ReductionResult {
        uint128 remainingLiquidity;
        uint256 amount0Decreased;
        uint256 amount1Decreased;
        uint256 amount0Collected;
        uint256 amount1Collected;
    }

    struct RangeChangeTerms {
        ReductionTerms exit;
        MintTerms entry;
    }

    /// @notice Standing permission. Inside these limits the executor acts without a per-action approval.
    struct StandingMandate {
        bool autoReduce;
        bool autoRangeChange;
        uint16 maxReductionBps;
        int24 tickFloor;
        int24 tickCeiling;
        uint256 maxHbarFee;
        uint32 maxActionsPerDay;
        uint64 expiry;
    }

    error Unauthorized();
    error InvalidPair();
    error InvalidMintTerms();
    error InvalidMintNonce();
    error MintNotApproved();
    error MintExpired();
    error FeeLimitExceeded();
    error TokenOperationFailed(address token);
    error IncorrectMintResult();
    error InvalidReductionTerms();
    error InvalidReductionNonce();
    error ReductionNotApproved();
    error ReductionExpired();
    error IncorrectReductionResult();
    error InvalidRangeChangeNonce();
    error RangeChangeNotApproved();
    error InvalidRangeChange();
    error PositionOutsideCustody();
    error HtsAssociationFailed(address token, int64 response);
    error HbarTransferFailed();
    error ReentrantCall();
    error HeartbeatInactive();
    error InvalidMandate();
    error OutsideMandate();
    error HeartbeatAlreadyActive();
    error InvalidHeartbeatTimeout();
    error HeartbeatSchedulingFailed();

    event ExecutorSet(address indexed executor);
    event MintApproved(uint256 indexed nonce, bytes32 indexed termsHash);
    event PositionMinted(
        uint256 indexed serial, uint256 indexed nonce, uint128 liquidity, uint256 amount0, uint256 amount1
    );
    event ReductionApproved(uint256 indexed serial, uint256 indexed nonce, bytes32 termsHash);
    event PositionReduced(
        uint256 indexed serial, uint256 indexed nonce, uint128 removedLiquidity, ReductionResult result
    );
    event RangeChangeApproved(uint256 indexed oldSerial, uint256 indexed nonce, bytes32 termsHash);
    event RangeChanged(
        uint256 indexed oldSerial, uint256 indexed newSerial, uint256 indexed nonce,
        uint128 newLiquidity, uint256 collected0, uint256 collected1, uint256 deposited0, uint256 deposited1
    );
    event PositionWithdrawn(uint256 indexed serial);
    event InventoryWithdrawn(uint256 amount0, uint256 amount1);
    event HeartbeatReceived(uint256 deadline);
    event HeartbeatScheduled(address indexed schedule, uint256 indexed epoch, uint256 checkAt);
    event HeartbeatStopped(uint256 indexed epoch);
    event HeartbeatScheduleFailed(int64 response);
    event MandateSet(StandingMandate mandate);
    event MandateCleared();

    IHtsAssociation private constant HTS = IHtsAssociation(address(0x167));
    IHeartbeatScheduler private constant HSS = IHeartbeatScheduler(address(0x16b));
    int64 private constant SUCCESS = 22;
    int64 private constant ALREADY_ASSOCIATED = 194;
    uint256 private constant CHECK_GAS = 2_000_000;
    uint256 private constant CHECK_GRACE = 15 seconds;

    address public immutable owner;
    IVaultToken public immutable token0;
    IVaultToken public immutable token1;
    ILiquidityPositionNft public immutable positionNft;
    ISaucerSwapPositionManager public immutable positionManager;
    uint24 public immutable feeTier;

    address public executor;
    uint256 public mintNonce;
    bytes32 public approvedMint;
    uint256 public reductionNonce;
    bytes32 public approvedReduction;
    uint256 public heartbeatTimeout;
    uint256 public heartbeatDeadline;
    uint256 public heartbeatEpoch;
    uint256 public heartbeatCheckAt;
    bool private entered;
    uint256 public rangeChangeNonce;
    bytes32 public approvedRangeChange;
    StandingMandate public mandate;
    uint256 public mandateDay;
    uint32 public mandateActionsToday;

    constructor(address owner_, address token0_, address token1_, address nft_, address manager_, uint24 fee_) {
        if (
            owner_ == address(0) || token0_ == address(0) || token0_ >= token1_ || nft_ == address(0)
                || manager_ == address(0) || fee_ == 0
        ) revert InvalidPair();

        owner = owner_;
        token0 = IVaultToken(token0_);
        token1 = IVaultToken(token1_);
        positionNft = ILiquidityPositionNft(nft_);
        positionManager = ISaucerSwapPositionManager(manager_);
        feeTier = fee_;
    }

    modifier onlyOwner() {
        if (msg.sender != owner) revert Unauthorized();
        _;
    }

    modifier nonReentrant() {
        if (entered) revert ReentrantCall();
        entered = true;
        _;
        entered = false;
    }

    /// @notice Passing the zero address revokes the executor. Every call invalidates pending requests.
    function setExecutor(address executor_) external onlyOwner nonReentrant {
        if (executor_ != executor && heartbeatDeadline != 0) _stopHeartbeat();
        executor = executor_;
        _invalidateApprovals();
        emit ExecutorSet(executor_);
    }

    /// @notice The owner must arm a fresh watchdog before delegating new risk.
    function startHeartbeat(uint256 timeout) external onlyOwner nonReentrant {
        if (!withdrawOnly()) revert HeartbeatAlreadyActive();
        if (executor == address(0)) revert Unauthorized();
        if (timeout < 30 seconds || timeout > 1 days) revert InvalidHeartbeatTimeout();

        ++heartbeatEpoch;
        _invalidateApprovals();
        heartbeatTimeout = timeout;
        heartbeatDeadline = block.timestamp + timeout;
        if (!_scheduleHeartbeatCheck()) revert HeartbeatSchedulingFailed();
    }

    function heartbeat() external nonReentrant {
        if (msg.sender != executor) revert Unauthorized();
        if (withdrawOnly()) revert HeartbeatInactive();
        heartbeatDeadline = block.timestamp + heartbeatTimeout;
        emit HeartbeatReceived(heartbeatDeadline);
    }

    /// @notice Only the vault's scheduled self-call can book a follow-up check.
    function checkHeartbeat(uint256 epoch, uint256 checkAt) external nonReentrant {
        if (msg.sender != address(this)) revert Unauthorized();
        if (epoch != heartbeatEpoch || checkAt != heartbeatCheckAt || checkAt == 0) return;

        // Hedera runs this self-call at or after checkAt, even if the EVM block clock lags.
        if (heartbeatDeadline <= checkAt || withdrawOnly() || !_scheduleHeartbeatCheck()) _stopHeartbeat();
    }

    function withdrawOnly() public view returns (bool) {
        return block.timestamp >= heartbeatDeadline || block.timestamp > heartbeatCheckAt + CHECK_GRACE;
    }

    function associateAssets() external onlyOwner nonReentrant {
        _associate(address(token0));
        _associate(address(token1));
        _associate(address(positionNft));
    }

    /// @notice Approve one mint. Use mintNonce + 1 for the next approval.
    function approveMint(uint256 nonce, MintTerms calldata terms) external onlyOwner nonReentrant {
        if (nonce != mintNonce + 1) revert InvalidMintNonce();
        if (withdrawOnly()) revert HeartbeatInactive();
        _validateMint(terms);

        mintNonce = nonce;
        approvedMint = _mintDigest(nonce, terms);
        emit MintApproved(nonce, approvedMint);
    }

    /// @notice Pull the owner's capital and mint straight to the vault in one atomic transaction.
    function executeMint(uint256 nonce, MintTerms calldata terms)
        external
        payable
        nonReentrant
        returns (uint256 serial)
    {
        if (msg.sender != executor) revert Unauthorized();
        if (withdrawOnly()) revert HeartbeatInactive();
        if (approvedMint == bytes32(0) || approvedMint != _mintDigest(nonce, terms)) revert MintNotApproved();
        if (block.timestamp > terms.deadline) revert MintExpired();
        if (msg.value > terms.maxHbarFee) revert FeeLimitExceeded();
        delete approvedMint;

        uint256 balance0 = _fundMint(token0, terms.amount0Desired);
        uint256 balance1 = _fundMint(token1, terms.amount1Desired);
        uint256 openingHbar = address(this).balance - msg.value;
        uint128 liquidity;
        uint256 amount0;
        uint256 amount1;
        (serial, liquidity, amount0, amount1) = _mintToVault(terms);

        _returnUnusedToken(token0, balance0, terms.amount0Desired - amount0);
        _returnUnusedToken(token1, balance1, terms.amount1Desired - amount1);
        _refundMintValue(openingHbar);
        emit PositionMinted(serial, nonce, liquidity, amount0, amount1);
    }

    /// @notice Approve one decrease and collection. Use reductionNonce + 1 for the next approval.
    function approveReduction(uint256 nonce, ReductionTerms calldata terms) external onlyOwner nonReentrant {
        if (nonce != reductionNonce + 1) revert InvalidReductionNonce();
        if (withdrawOnly()) revert HeartbeatInactive();
        _validateReduction(terms);

        reductionNonce = nonce;
        approvedReduction = _reductionDigest(nonce, terms);
        emit ReductionApproved(terms.serial, nonce, approvedReduction);
    }

    /// @notice Remove an exact number of liquidity units and collect to the vault.
    function executeReduction(uint256 nonce, ReductionTerms calldata terms)
        external
        nonReentrant
        returns (ReductionResult memory result)
    {
        if (msg.sender != executor) revert Unauthorized();
        if (withdrawOnly()) revert HeartbeatInactive();
        if (approvedReduction == bytes32(0) || approvedReduction != _reductionDigest(nonce, terms)) {
            revert ReductionNotApproved();
        }
        if (block.timestamp > terms.deadline) revert ReductionExpired();
        delete approvedReduction;

        result = _reduce(terms);
        emit PositionReduced(terms.serial, nonce, terms.liquidity, result);
    }

    /// @notice Approve an atomic range replacement funded only by the exiting position.
    function approveRangeChange(uint256 nonce, RangeChangeTerms calldata terms) external onlyOwner nonReentrant {
        if (nonce != rangeChangeNonce + 1) revert InvalidRangeChangeNonce();
        if (withdrawOnly()) revert HeartbeatInactive();
        _validateReduction(terms.exit);
        _validateMint(terms.entry);

        rangeChangeNonce = nonce;
        approvedRangeChange = _rangeChangeDigest(nonce, terms);
        emit RangeChangeApproved(terms.exit.serial, nonce, approvedRangeChange);
    }

    function executeRangeChange(uint256 nonce, RangeChangeTerms calldata terms)
        external payable nonReentrant returns (uint256 newSerial)
    {
        if (msg.sender != executor) revert Unauthorized();
        if (withdrawOnly()) revert HeartbeatInactive();
        if (approvedRangeChange == bytes32(0) || approvedRangeChange != _rangeChangeDigest(nonce, terms)) {
            revert RangeChangeNotApproved();
        }
        if (block.timestamp > terms.exit.deadline) revert ReductionExpired();
        if (block.timestamp > terms.entry.deadline) revert MintExpired();
        if (msg.value > terms.entry.maxHbarFee) revert FeeLimitExceeded();
        delete approvedRangeChange;

        newSerial = _changeRange(nonce, terms);
    }

    /// @notice The owner chooses which actions run without a per-action approval, and their limits.
    function setMandate(StandingMandate calldata mandate_) external onlyOwner nonReentrant {
        if (withdrawOnly()) revert HeartbeatInactive();
        if (
            executor == address(0) || mandate_.expiry <= block.timestamp || mandate_.maxActionsPerDay == 0
                || mandate_.maxReductionBps > 10_000 || (mandate_.autoReduce && mandate_.maxReductionBps == 0)
                || (mandate_.autoRangeChange && mandate_.tickFloor >= mandate_.tickCeiling)
        ) revert InvalidMandate();
        mandate = mandate_;
        delete mandateActionsToday;
        emit MandateSet(mandate_);
    }

    /// @notice Return every action to per-action approval.
    function clearMandate() external onlyOwner nonReentrant {
        delete mandate;
        emit MandateCleared();
    }

    /// @notice Reduce a position inside the standing mandate. Proceeds stay in the vault.
    function executeMandateReduction(ReductionTerms calldata terms)
        external
        nonReentrant
        returns (ReductionResult memory result)
    {
        _useMandate(mandate.autoReduce);
        _validateReduction(terms);
        if (uint256(terms.liquidity) * 10_000 > uint256(_positionLiquidity(terms.serial)) * mandate.maxReductionBps) {
            revert OutsideMandate();
        }
        result = _reduce(terms);
        emit PositionReduced(terms.serial, 0, terms.liquidity, result);
    }

    /// @notice Replace a range inside the standing mandate, funded only by the exiting position.
    function executeMandateRangeChange(RangeChangeTerms calldata terms)
        external
        payable
        nonReentrant
        returns (uint256 newSerial)
    {
        _useMandate(mandate.autoRangeChange);
        _validateReduction(terms.exit);
        _validateMint(terms.entry);
        if (
            terms.entry.tickLower < mandate.tickFloor || terms.entry.tickUpper > mandate.tickCeiling
                || terms.entry.maxHbarFee > mandate.maxHbarFee || msg.value > terms.entry.maxHbarFee
        ) revert OutsideMandate();
        newSerial = _changeRange(0, terms);
    }

    function _useMandate(bool allowed) private {
        if (msg.sender != executor) revert Unauthorized();
        if (withdrawOnly()) revert HeartbeatInactive();
        if (!allowed || block.timestamp > mandate.expiry) revert OutsideMandate();
        uint256 today = block.timestamp / 1 days;
        if (today != mandateDay) {
            mandateDay = today;
            delete mandateActionsToday;
        }
        if (++mandateActionsToday > mandate.maxActionsPerDay) revert OutsideMandate();
    }

    function _changeRange(uint256 nonce, RangeChangeTerms calldata terms) private returns (uint256 newSerial) {
        ReductionResult memory collected = _reduce(terms.exit);
        if (collected.remainingLiquidity != 0 || terms.entry.amount0Desired > collected.amount0Collected
            || terms.entry.amount1Desired > collected.amount1Collected) revert InvalidRangeChange();

        uint256 balance0 = _allowRangeDeposit(token0, terms.entry.amount0Desired);
        uint256 balance1 = _allowRangeDeposit(token1, terms.entry.amount1Desired);
        uint256 openingHbar = address(this).balance - msg.value;
        uint128 newLiquidity;
        uint256 deposited0;
        uint256 deposited1;
        (newSerial, newLiquidity, deposited0, deposited1) = _mintToVault(terms.entry);
        if (newSerial == terms.exit.serial) revert InvalidRangeChange();
        _checkRangeDeposit(token0, balance0 - deposited0);
        _checkRangeDeposit(token1, balance1 - deposited1);
        _refundMintValue(openingHbar);
        emit RangeChanged(terms.exit.serial, newSerial, nonce, newLiquidity,
            collected.amount0Collected, collected.amount1Collected, deposited0, deposited1);
    }

    function _reduce(ReductionTerms calldata terms) private returns (ReductionResult memory result) {

        uint128 beforeLiquidity = _positionLiquidity(terms.serial);
        if (terms.liquidity > beforeLiquidity) revert InvalidReductionTerms();
        (result.amount0Decreased, result.amount1Decreased) = positionManager.decreaseLiquidity(
            ISaucerSwapPositionManager.DecreaseLiquidityParams({
                tokenSN: terms.serial,
                liquidity: terms.liquidity,
                amount0Min: terms.amount0Min,
                amount1Min: terms.amount1Min,
                deadline: terms.deadline
            })
        );
        (result.amount0Collected, result.amount1Collected) = _collectToVault(terms.serial);
        result.remainingLiquidity = _positionLiquidity(terms.serial);
        if (
            result.remainingLiquidity != beforeLiquidity - terms.liquidity || result.amount0Decreased < terms.amount0Min
                || result.amount1Decreased < terms.amount1Min || result.amount0Collected < terms.amount0Min
                || result.amount1Collected < terms.amount1Min
        ) revert IncorrectReductionResult();
    }

    function withdrawPosition(uint256 serial) external onlyOwner nonReentrant {
        if (positionNft.ownerOf(serial) != address(this)) revert PositionOutsideCustody();
        ++reductionNonce;
        delete approvedReduction;
        ++rangeChangeNonce;
        delete approvedRangeChange;
        positionNft.transferFrom(address(this), owner, serial);
        if (positionNft.ownerOf(serial) != owner) revert PositionOutsideCustody();
        emit PositionWithdrawn(serial);
    }

    function withdrawHbar(uint256 amount) external onlyOwner nonReentrant {
        _sendHbar(owner, amount);
    }

    /// @notice Recover either idle vault asset, including in withdraw-only mode.
    function withdrawInventory(uint256 amount0, uint256 amount1) external onlyOwner nonReentrant {
        _sendTokenToOwner(token0, amount0);
        _sendTokenToOwner(token1, amount1);
        emit InventoryWithdrawn(amount0, amount1);
    }

    receive() external payable {}

    function _scheduleHeartbeatCheck() private returns (bool) {
        for (uint256 offset; offset < 4; ++offset) {
            uint256 checkAt = heartbeatDeadline + offset;
            if (!HSS.hasScheduleCapacity(checkAt, CHECK_GAS)) continue;

            (int64 response, address schedule) = HSS.scheduleCall(
                address(this), checkAt, CHECK_GAS, 0, abi.encodeCall(this.checkHeartbeat, (heartbeatEpoch, checkAt))
            );
            if (response != SUCCESS || schedule == address(0)) {
                emit HeartbeatScheduleFailed(response);
                return false;
            }
            heartbeatCheckAt = checkAt;
            emit HeartbeatScheduled(schedule, heartbeatEpoch, checkAt);
            return true;
        }
        emit HeartbeatScheduleFailed(0);
        return false;
    }

    function _stopHeartbeat() private {
        delete heartbeatDeadline;
        delete heartbeatCheckAt;
        delete approvedMint;
        delete approvedReduction;
        delete approvedRangeChange;
        delete mandate;
        emit HeartbeatStopped(heartbeatEpoch);
    }

    function _invalidateApprovals() private {
        ++mintNonce;
        ++reductionNonce;
        ++rangeChangeNonce;
        delete approvedMint;
        delete approvedReduction;
        delete approvedRangeChange;
        delete mandate;
    }

    function _mintDigest(uint256 nonce, MintTerms calldata terms) private view returns (bytes32) {
        return keccak256(abi.encode(block.chainid, address(this), nonce, terms));
    }

    function _reductionDigest(uint256 nonce, ReductionTerms calldata terms) private view returns (bytes32) {
        return keccak256(abi.encode(block.chainid, address(this), this.executeReduction.selector, nonce, terms));
    }

    function _rangeChangeDigest(uint256 nonce, RangeChangeTerms calldata terms) private view returns (bytes32) {
        return keccak256(abi.encode(block.chainid, address(this), this.executeRangeChange.selector, nonce, terms));
    }

    function _validateMint(MintTerms calldata terms) private view {
        if (executor == address(0) || terms.tickLower >= terms.tickUpper || terms.amount0Min == 0
            || terms.amount1Min == 0 || terms.amount0Min > terms.amount0Desired
            || terms.amount1Min > terms.amount1Desired) revert InvalidMintTerms();
        if (block.timestamp > terms.deadline) revert MintExpired();
    }

    function _validateReduction(ReductionTerms calldata terms) private view {
        if (terms.serial == 0 || terms.liquidity == 0 || (terms.amount0Min == 0 && terms.amount1Min == 0)) {
            revert InvalidReductionTerms();
        }
        if (block.timestamp > terms.deadline) revert ReductionExpired();
    }

    function _positionLiquidity(uint256 serial) private view returns (uint128) {
        if (positionNft.ownerOf(serial) != address(this)) revert PositionOutsideCustody();
        ISaucerSwapPositionManager.Position memory position = positionManager.positions(serial);
        if (position.token0 != address(token0) || position.token1 != address(token1) || position.fee != feeTier) {
            revert InvalidPair();
        }
        return position.liquidity;
    }

    function _collectToVault(uint256 serial) private returns (uint256 amount0, uint256 amount1) {
        uint256 before0 = token0.balanceOf(address(this));
        uint256 before1 = token1.balanceOf(address(this));
        (amount0, amount1) = positionManager.collect(
            ISaucerSwapPositionManager.CollectParams({
                tokenSN: serial, recipient: address(this), amount0Max: type(uint128).max, amount1Max: type(uint128).max
            })
        );
        if (
            token0.balanceOf(address(this)) != before0 + amount0 || token1.balanceOf(address(this)) != before1 + amount1
        ) {
            revert IncorrectReductionResult();
        }
    }

    function _sendTokenToOwner(IVaultToken token, uint256 amount) private {
        if (amount == 0) return;
        uint256 beforeBalance = token.balanceOf(owner);
        if (!token.transfer(owner, amount) || token.balanceOf(owner) != beforeBalance + amount) {
            revert TokenOperationFailed(address(token));
        }
    }

    function _associate(address token) private {
        int64 response = HTS.associateToken(address(this), token);
        if (response != SUCCESS && response != ALREADY_ASSOCIATED) revert HtsAssociationFailed(token, response);
    }

    function _fundMint(IVaultToken token, uint256 amount) private returns (uint256 beforeBalance) {
        beforeBalance = token.balanceOf(address(this));
        if (
            !token.transferFrom(owner, address(this), amount)
                || token.balanceOf(address(this)) != beforeBalance + amount
                || !token.approve(address(positionManager), amount)
        ) revert TokenOperationFailed(address(token));
    }

    function _returnUnusedToken(IVaultToken token, uint256 beforeBalance, uint256 unused) private {
        if (!token.approve(address(positionManager), 0) || token.balanceOf(address(this)) != beforeBalance + unused) {
            revert TokenOperationFailed(address(token));
        }
        if (unused != 0 && (!token.transfer(owner, unused) || token.balanceOf(address(this)) != beforeBalance)) {
            revert TokenOperationFailed(address(token));
        }
    }

    function _allowRangeDeposit(IVaultToken token, uint256 maximum) private returns (uint256 beforeBalance) {
        beforeBalance = token.balanceOf(address(this));
        if (!token.approve(address(positionManager), maximum)) revert TokenOperationFailed(address(token));
    }

    function _checkRangeDeposit(IVaultToken token, uint256 expected) private {
        if (!token.approve(address(positionManager), 0) || token.balanceOf(address(this)) != expected) {
            revert TokenOperationFailed(address(token));
        }
    }

    function _mintToVault(MintTerms calldata terms)
        private returns (uint256 serial, uint128 liquidity, uint256 amount0, uint256 amount1)
    {
        ISaucerSwapPositionManager.MintParams memory params = ISaucerSwapPositionManager.MintParams({
            token0: address(token0),
            token1: address(token1),
            fee: feeTier,
            tickLower: terms.tickLower,
            tickUpper: terms.tickUpper,
            amount0Desired: terms.amount0Desired,
            amount1Desired: terms.amount1Desired,
            amount0Min: terms.amount0Min,
            amount1Min: terms.amount1Min,
            recipient: address(this),
            deadline: terms.deadline
        });
        bytes[] memory calls = new bytes[](2);
        calls[0] = abi.encodeCall(positionManager.mint, (params));
        calls[1] = abi.encodeCall(positionManager.refundETH, ());
        bytes[] memory results = positionManager.multicall{value: msg.value}(calls);
        (serial, liquidity, amount0, amount1) = abi.decode(results[0], (uint256, uint128, uint256, uint256));
        if (liquidity == 0 || amount0 < terms.amount0Min || amount1 < terms.amount1Min || amount0 > terms.amount0Desired
            || amount1 > terms.amount1Desired) revert IncorrectMintResult();
        if (positionNft.ownerOf(serial) != address(this)) revert PositionOutsideCustody();
    }

    function _refundMintValue(uint256 openingHbar) private {
        uint256 hbarRefund = address(this).balance - openingHbar;
        if (hbarRefund > msg.value) hbarRefund = msg.value;
        if (hbarRefund != 0) _sendHbar(msg.sender, hbarRefund);
    }

    function _sendHbar(address recipient, uint256 amount) private {
        (bool sent,) = recipient.call{value: amount}("");
        if (!sent) revert HbarTransferFailed();
    }
}
