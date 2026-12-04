// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

interface IAquaLiquidity {
    function pull(address maker, bytes32 strategyHash, address token, uint256 amount, address to) external;
    function push(address maker, address app, bytes32 strategyHash, address token, uint256 amount) external;
}

interface IAquaPolicyAsset {
    function approve(address spender, uint256 amount) external returns (bool);
    function transferFrom(address sender, address recipient, uint256 amount) external returns (bool);
}

/// @notice Single-maker, single-taker Aqua consumer for an equal-decimal, six-decimal token pair.
contract AquaPolicyConsumer {
    struct Policy {
        string requestId;
        string consumer;
        string market;
        string valuation;
        uint256 minAllocation;
        uint256 allocationLimit;
        uint256 minPrice;
        uint256 maxPrice;
        uint64 expiresAt;
    }

    error InvalidPolicy();
    error OutOfBounds();
    error PolicyUsed();
    error SettlementFailed();

    uint256 private constant SCALE = 1_000_000;
    uint256 private constant MAX_SIGNATURE_S = 0x7fffffffffffffffffffffffffffffff5d576e7357a4501ddfe92f46681b20a0;
    bytes32 private constant DOMAIN_TYPE = keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)");
    bytes32 private constant POLICY_TYPE = keccak256(
        "LiquidityPolicy(string requestId,string consumer,string market,string valuation,uint256 minAllocation,uint256 allocationLimit,uint256 minPrice,uint256 maxPrice,uint64 expiresAt)"
    );

    IAquaLiquidity public immutable aqua;
    address public immutable maker;
    address public immutable taker;
    address public immutable issuer;
    address public immutable base;
    IAquaPolicyAsset public immutable quote;
    bytes32 public immutable strategyHash;
    bytes32 private immutable consumerId;
    bytes32 private immutable marketId;
    mapping(bytes32 => bool) public consumed;
    bool private filling;

    constructor(address aqua_, address maker_, address taker_, address issuer_, address base_, address quote_,
        string memory consumer, string memory market) {
        if (aqua_.code.length == 0 || maker_ == address(0) || taker_ == address(0) || maker_ == taker_ || issuer_ == address(0) ||
            base_.code.length == 0 || quote_.code.length == 0 || base_ == quote_) revert InvalidPolicy();
        aqua = IAquaLiquidity(aqua_);
        maker = maker_;
        taker = taker_;
        issuer = issuer_;
        base = base_;
        quote = IAquaPolicyAsset(quote_);
        consumerId = keccak256(bytes(consumer));
        marketId = keccak256(bytes(market));
        strategyHash = keccak256(strategy());
    }

    function strategy() public view returns (bytes memory) {
        return abi.encode(address(this), maker, taker, base, address(quote));
    }

    function fill(Policy calldata policy, uint256 amount, uint256 price, bytes calldata signature) external {
        if (filling || msg.sender != taker || block.timestamp >= policy.expiresAt || keccak256(bytes(policy.consumer)) != consumerId ||
            keccak256(bytes(policy.market)) != marketId || !_signedByIssuer(policy, signature)) revert InvalidPolicy();
        if (amount == 0 || price == 0 || amount < policy.minAllocation || amount > policy.allocationLimit ||
            price < policy.minPrice || price > policy.maxPrice) revert OutOfBounds();
        uint256 quoteAmount = (amount * price + SCALE - 1) / SCALE;
        if (quoteAmount * SCALE > amount * policy.maxPrice) revert OutOfBounds();

        bytes32 requestId = keccak256(bytes(policy.requestId));
        if (consumed[requestId]) revert PolicyUsed();
        consumed[requestId] = true;
        filling = true;

        if (!quote.transferFrom(taker, address(this), quoteAmount) || !quote.approve(address(aqua), quoteAmount)) revert SettlementFailed();
        aqua.push(maker, address(this), strategyHash, address(quote), quoteAmount);
        aqua.pull(maker, strategyHash, base, amount, taker);
        if (!quote.approve(address(aqua), 0)) revert SettlementFailed();
        filling = false;
    }

    function _signedByIssuer(Policy calldata policy, bytes calldata signature) private view returns (bool) {
        if (signature.length != 65) return false;
        bytes32 r;
        bytes32 s;
        uint8 v;
        assembly {
            r := calldataload(signature.offset)
            s := calldataload(add(signature.offset, 32))
            v := byte(0, calldataload(add(signature.offset, 64)))
        }
        if (uint256(s) > MAX_SIGNATURE_S || (v != 27 && v != 28)) return false;
        bytes32 domain = keccak256(abi.encode(DOMAIN_TYPE, keccak256("MakerMind Liquidity Policy"), keccak256("1"), block.chainid, address(this)));
        return ecrecover(keccak256(abi.encodePacked("\x19\x01", domain, _policyHash(policy))), v, r, s) == issuer;
    }

    function _policyHash(Policy calldata policy) private pure returns (bytes32) {
        return keccak256(abi.encode(POLICY_TYPE, keccak256(bytes(policy.requestId)), keccak256(bytes(policy.consumer)),
            keccak256(bytes(policy.market)), keccak256(bytes(policy.valuation)), policy.minAllocation, policy.allocationLimit,
            policy.minPrice, policy.maxPrice, policy.expiresAt));
    }
}
