// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {BridgeTransferVault, IBridgeOft} from "../contracts/BridgeTransferVault.sol";
import {MintToken, Vm} from "./MandateVault.t.sol";

contract BridgeTransferVaultTest {
    Vm private constant VM = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));
    uint32 private constant REMOTE = 40451;
    address private constant OWNER = address(0x1001);
    address private constant EXECUTOR = address(0x1002);
    address private constant DESTINATION = address(0x1003);
    bytes32 private constant PEER = bytes32(uint256(0x2001));
    bytes32 private constant GUID = bytes32(uint256(0x5001));

    MintToken private token;
    BridgeOftMock private oft;
    BridgeTransferVault private vault;

    function setUp() public {
        token = new MintToken();
        oft = new BridgeOftMock(token, GUID);
        oft.setPeer(REMOTE, PEER);
        uint32[] memory destinations = new uint32[](1);
        destinations[0] = REMOTE;
        BridgeTransferVault.Route[] memory routes = new BridgeTransferVault.Route[](1);
        routes[0] = BridgeTransferVault.Route(DESTINATION, PEER);
        vault = new BridgeTransferVault(OWNER, oft, destinations, routes);
        token.mint(address(vault), 100);
        VM.deal(EXECUTOR, 10 ether);
        VM.prank(OWNER);
        vault.setExecutor(EXECUTOR);
    }

    function testApprovedTransferPaysOnlyTheNamedVault() public {
        BridgeTransferVault.TransferTerms memory terms = _terms();
        uint256 nonce = _approve(terms);
        VM.prank(EXECUTOR);
        require(vault.execute{value: 1 ether}(nonce, terms) == GUID);
        require(oft.recipient() == DESTINATION && oft.refundAddress() == address(vault));
        require(token.balanceOf(address(vault)) == 80 && token.allowance(address(vault), address(oft)) == 0);
        require(vault.approval() == bytes32(0));
        require(token.balanceOf(DESTINATION) == 0, "sent is not delivered");
        oft.deliver();
        require(token.balanceOf(DESTINATION) == 20, "the relayed delivery credits the named address");
        VM.expectRevert(BridgeTransferVault.InvalidApproval.selector);
        VM.prank(EXECUTOR);
        vault.execute{value: 1 ether}(nonce, terms);
    }

    function testRejectsAlteredTermsChangedPeerAndOutOfCapFee() public {
        BridgeTransferVault.TransferTerms memory terms = _terms();
        uint256 nonce = _approve(terms);
        terms.amount++;
        VM.expectRevert(BridgeTransferVault.InvalidApproval.selector);
        VM.prank(EXECUTOR);
        vault.execute{value: 1 ether}(nonce, terms);
        terms.amount--;

        oft.setPeer(REMOTE, bytes32(uint256(0x2002)));
        VM.expectRevert(BridgeTransferVault.InvalidTerms.selector);
        VM.prank(EXECUTOR);
        vault.execute{value: 1 ether}(nonce, terms);
        oft.setPeer(REMOTE, PEER);

        oft.setFee(2 ether);
        VM.expectRevert(BridgeTransferVault.UnexpectedFee.selector);
        VM.prank(EXECUTOR);
        vault.execute{value: 2 ether}(nonce, terms);
        require(token.balanceOf(address(vault)) == 100);
    }

    function testOnlyOwnerCanApproveRecoverAndRevoke() public {
        BridgeTransferVault.TransferTerms memory terms = _terms();
        uint256 nonce = vault.nonce() + 1;
        VM.expectRevert(BridgeTransferVault.Unauthorized.selector);
        VM.prank(EXECUTOR);
        vault.approveTransfer(nonce, terms);
        VM.expectRevert(BridgeTransferVault.Unauthorized.selector);
        VM.prank(EXECUTOR);
        vault.recover(20, 0);

        nonce = _approve(terms);
        VM.prank(OWNER);
        vault.setExecutor(address(0));
        VM.expectRevert(BridgeTransferVault.Unauthorized.selector);
        VM.prank(EXECUTOR);
        vault.execute{value: 1 ether}(nonce, terms);
        VM.prank(OWNER);
        vault.recover(100, 0);
        require(token.balanceOf(OWNER) == 100);
    }

    function testUnknownRouteCannotBeApproved() public {
        BridgeTransferVault.TransferTerms memory terms = _terms();
        terms.destination = 40161;
        uint256 nonce = vault.nonce() + 1;
        VM.expectRevert(BridgeTransferVault.InvalidTerms.selector);
        VM.prank(OWNER);
        vault.approveTransfer(nonce, terms);
    }

    function _terms() private view returns (BridgeTransferVault.TransferTerms memory) {
        return BridgeTransferVault.TransferTerms(REMOTE, 20, 20, 1 ether, block.timestamp + 60, "");
    }

    function _approve(BridgeTransferVault.TransferTerms memory terms) private returns (uint256 next) {
        next = vault.nonce() + 1;
        VM.prank(OWNER);
        vault.approveTransfer(next, terms);
    }
}

contract BridgeOftMock is IBridgeOft {
    MintToken private immutable asset;
    bytes32 private immutable guid;
    address public recipient;
    address public refundAddress;
    uint256 private pending;
    uint256 private feeAmount = 1 ether;
    mapping(uint32 => bytes32) public peers;

    constructor(MintToken asset_, bytes32 guid_) {
        asset = asset_;
        guid = guid_;
    }

    function token() external view returns (address) { return address(asset); }
    function approvalRequired() external pure returns (bool) { return true; }
    function setPeer(uint32 eid, bytes32 peer) external { peers[eid] = peer; }
    function setFee(uint256 fee) external { feeAmount = fee; }
    function quoteSend(SendParam calldata, bool) external view returns (MessagingFee memory) {
        return MessagingFee(feeAmount, 0);
    }

    function send(SendParam calldata params, MessagingFee calldata fee, address refund)
        external payable returns (MessagingReceipt memory, OftReceipt memory)
    {
        require(msg.value == fee.nativeFee && asset.transferFrom(msg.sender, address(this), params.amountLD));
        recipient = address(uint160(uint256(params.to)));
        refundAddress = refund;
        pending = params.amountLD;
        return (MessagingReceipt(guid, 1, fee), OftReceipt(params.amountLD, params.amountLD));
    }

    function deliver() external {
        uint256 amount = pending;
        pending = 0;
        require(asset.transfer(recipient, amount));
    }
}
