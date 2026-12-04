// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IHtsAssociation, IVaultToken} from "./MandateVault.sol";

interface IBridgeOft {
    struct SendParam {
        uint32 dstEid;
        bytes32 to;
        uint256 amountLD;
        uint256 minAmountLD;
        bytes extraOptions;
        bytes composeMsg;
        bytes oftCmd;
    }

    struct MessagingFee { uint256 nativeFee; uint256 lzTokenFee; }
    struct MessagingReceipt { bytes32 guid; uint64 nonce; MessagingFee fee; }
    struct OftReceipt { uint256 amountSentLD; uint256 amountReceivedLD; }

    function approvalRequired() external view returns (bool);
    function token() external view returns (address);
    function peers(uint32 eid) external view returns (bytes32);
    function quoteSend(SendParam calldata params, bool payInLzToken) external view returns (MessagingFee memory);
    function send(SendParam calldata params, MessagingFee calldata fee, address refundAddress)
        external payable returns (MessagingReceipt memory, OftReceipt memory);
}

/// @notice Holds bridge inventory for one owner and one OFT. Execution always targets a fixed vault on the remote chain.
contract BridgeTransferVault {
    struct Route { address vault; bytes32 peer; }
    struct TransferTerms {
        uint32 destination;
        uint256 amount;
        uint256 minimum;
        uint256 maxNativeFee;
        uint256 deadline;
        bytes options;
    }

    error Unauthorized();
    error InvalidTerms();
    error InvalidApproval();
    error UnexpectedFee();
    error UnexpectedSettlement();
    error ReentrantCall();

    event TransferApproved(uint256 indexed nonce, bytes32 indexed termsHash);
    event TransferSent(uint256 indexed nonce, bytes32 indexed guid, uint32 indexed destination,
        address recipient, uint256 amountSent, uint256 amountReceived);

    address public immutable owner;
    IVaultToken public immutable asset;
    IBridgeOft public immutable oft;
    mapping(uint32 => Route) public routes;
    address public executor;
    uint256 public nonce;
    bytes32 public approval;
    bool private entered;

    constructor(address owner_, IBridgeOft oft_, uint32[] memory destinations, Route[] memory routes_) {
        if (owner_ == address(0) || address(oft_).code.length == 0 || destinations.length == 0 ||
            destinations.length != routes_.length) revert InvalidTerms();
        owner = owner_;
        oft = oft_;
        address assetAddress = oft_.token();
        if (assetAddress == address(0)) revert InvalidTerms();
        asset = IVaultToken(assetAddress);
        for (uint256 i; i < destinations.length; ++i) {
            Route memory route = routes_[i];
            if (destinations[i] == 0 || route.vault == address(0) || route.peer == bytes32(0) ||
                routes[destinations[i]].vault != address(0)) revert InvalidTerms();
            routes[destinations[i]] = route;
        }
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

    function setExecutor(address next) external onlyOwner nonReentrant {
        executor = next;
        ++nonce;
        delete approval;
    }

    function associateAsset() external onlyOwner nonReentrant {
        if (block.chainid != 296) revert InvalidTerms();
        int64 result = IHtsAssociation(address(0x167)).associateToken(address(this), address(asset));
        if (result != 22 && result != 194) revert UnexpectedSettlement();
    }

    function approveTransfer(uint256 requestedNonce, TransferTerms calldata terms) external onlyOwner nonReentrant {
        if (requestedNonce != nonce + 1 || executor == address(0)) revert InvalidApproval();
        _sendParam(terms);
        nonce = requestedNonce;
        approval = _digest(requestedNonce, terms);
        emit TransferApproved(nonce, approval);
    }

    function quote(TransferTerms calldata terms) external view returns (uint256) {
        return oft.quoteSend(_sendParam(terms), false).nativeFee;
    }

    function execute(uint256 approvedNonce, TransferTerms calldata terms) external payable nonReentrant returns (bytes32 guid) {
        if (msg.sender != executor) revert Unauthorized();
        if (approval == bytes32(0) || approval != _digest(approvedNonce, terms)) revert InvalidApproval();
        IBridgeOft.SendParam memory params = _sendParam(terms);
        IBridgeOft.MessagingFee memory fee = oft.quoteSend(params, false);
        if (fee.nativeFee != msg.value || fee.nativeFee > terms.maxNativeFee || fee.lzTokenFee != 0) revert UnexpectedFee();
        delete approval;

        uint256 balance = asset.balanceOf(address(this));
        bool needsApproval = oft.approvalRequired();
        if (needsApproval && !asset.approve(address(oft), terms.amount)) revert UnexpectedSettlement();
        (IBridgeOft.MessagingReceipt memory message, IBridgeOft.OftReceipt memory transfer) =
            oft.send{value: fee.nativeFee}(params, fee, address(this));
        if (needsApproval && !asset.approve(address(oft), 0)) revert UnexpectedSettlement();
        if (message.guid == bytes32(0) || transfer.amountSentLD != terms.amount || transfer.amountReceivedLD < terms.minimum ||
            transfer.amountReceivedLD > terms.amount || asset.balanceOf(address(this)) + terms.amount != balance) {
            revert UnexpectedSettlement();
        }
        emit TransferSent(approvedNonce, message.guid, terms.destination, routes[terms.destination].vault,
            transfer.amountSentLD, transfer.amountReceivedLD);
        return message.guid;
    }

    function recover(uint256 amount, uint256 nativeAmount) external onlyOwner nonReentrant {
        if (amount != 0 && !asset.transfer(owner, amount)) revert UnexpectedSettlement();
        if (nativeAmount != 0) {
            (bool paid,) = owner.call{value: nativeAmount}("");
            if (!paid) revert UnexpectedSettlement();
        }
    }

    receive() external payable {}

    function _sendParam(TransferTerms calldata terms) private view returns (IBridgeOft.SendParam memory) {
        Route memory route = routes[terms.destination];
        if (route.vault == address(0) || oft.peers(terms.destination) != route.peer || terms.amount == 0 ||
            terms.minimum == 0 || terms.minimum > terms.amount || block.timestamp > terms.deadline) revert InvalidTerms();
        return IBridgeOft.SendParam(terms.destination, bytes32(uint256(uint160(route.vault))), terms.amount,
            terms.minimum, terms.options, "", "");
    }

    function _digest(uint256 approvedNonce, TransferTerms calldata terms) private view returns (bytes32) {
        return keccak256(abi.encode(block.chainid, address(this), approvedNonce, terms));
    }
}
