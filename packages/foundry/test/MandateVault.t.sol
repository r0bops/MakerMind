// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {
    IHeartbeatScheduler,
    ILiquidityPositionNft,
    ISaucerSwapPositionManager,
    IVaultToken,
    MandateVault
} from "../contracts/MandateVault.sol";

interface Vm {
    function deal(address account, uint256 balance) external;
    function etch(address target, bytes calldata code) external;
    function expectRevert(bytes4 selector) external;
    function prank(address sender) external;
    function warp(uint256 timestamp) external;
}

contract MandateVaultTest {
    Vm private constant VM = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));
    address private constant OWNER = address(0x1001);
    address private constant EXECUTOR = address(0x1002);
    TestHeartbeatScheduler private constant SCHEDULER = TestHeartbeatScheduler(address(0x16b));
    uint256 private constant HEARTBEAT_TIMEOUT = 120 seconds;

    MintToken private token0;
    MintToken private token1;
    MintPositionNft private nft;
    MintPositionManager private manager;
    MandateVault private vault;

    function setUp() public {
        VM.etch(address(SCHEDULER), address(new TestHeartbeatScheduler()).code);
        MintToken first = new MintToken();
        MintToken second = new MintToken();
        (token0, token1) = address(first) < address(second) ? (first, second) : (second, first);
        nft = new MintPositionNft();
        manager = new MintPositionManager(nft);
        vault = new MandateVault(OWNER, address(token0), address(token1), address(nft), address(manager), 3000);

        token0.mint(OWNER, 1000);
        token1.mint(OWNER, 1000);
        VM.deal(EXECUTOR, 10 ether);
        VM.deal(address(vault), 3 ether);
        VM.prank(OWNER);
        token0.approve(address(vault), 1000);
        VM.prank(OWNER);
        token1.approve(address(vault), 1000);
        VM.prank(OWNER);
        vault.setExecutor(EXECUTOR);
        VM.prank(OWNER);
        vault.startHeartbeat(HEARTBEAT_TIMEOUT);
    }

    function testMintKeepsNftInVaultAndReturnsUnusedAssets() public {
        MandateVault.MintTerms memory terms = _mintTerms();
        uint256 nonce = _approveMint(terms);
        VM.prank(EXECUTOR);
        uint256 serial = vault.executeMint{value: 2 ether}(nonce, terms);

        require(nft.ownerOf(serial) == address(vault), "vault must hold the position");
        require(token0.balanceOf(OWNER) == 910 && token1.balanceOf(OWNER) == 910, "owner pays only actual amounts");
        require(token0.balanceOf(address(vault)) == 0 && token1.balanceOf(address(vault)) == 0, "return excess tokens");
        require(token0.allowance(address(vault), address(manager)) == 0, "clear token0 allowance");
        require(token1.allowance(address(vault), address(manager)) == 0, "clear token1 allowance");
        require(EXECUTOR.balance == 9 ether, "executor pays only the mint fee");
        require(address(vault).balance == 3 ether, "vault keeps its existing HBAR");

        VM.expectRevert(MandateVault.MintNotApproved.selector);
        VM.prank(EXECUTOR);
        vault.executeMint(nonce, terms);
    }

    function testMintRevertLeavesOwnerCapitalAndCanBeRetried() public {
        MandateVault.MintTerms memory terms = _mintTerms();
        uint256 nonce = _approveMint(terms);
        manager.setOutcome(MintPositionManager.Outcome.RevertAfterMint);

        VM.expectRevert(MintPositionManager.MintFailed.selector);
        VM.prank(EXECUTOR);
        vault.executeMint{value: 2 ether}(nonce, terms);

        _assertMintReverted();
        manager.setOutcome(MintPositionManager.Outcome.Success);
        VM.prank(EXECUTOR);
        uint256 serial = vault.executeMint{value: 2 ether}(nonce, terms);
        require(nft.ownerOf(serial) == address(vault), "original owner approval permits a retry");
    }

    function testMintRollsBackIfManagerTransfersNftOutsideVault() public {
        MandateVault.MintTerms memory terms = _mintTerms();
        uint256 nonce = _approveMint(terms);
        manager.setOutcome(MintPositionManager.Outcome.WrongRecipient);

        VM.expectRevert(MandateVault.PositionOutsideCustody.selector);
        VM.prank(EXECUTOR);
        vault.executeMint{value: 2 ether}(nonce, terms);

        _assertMintReverted();
    }

    function testOwnerRecoversPositionAfterRevokingExecutor() public {
        MandateVault.MintTerms memory terms = _mintTerms();
        uint256 nonce = _approveMint(terms);
        VM.prank(EXECUTOR);
        uint256 serial = vault.executeMint{value: 2 ether}(nonce, terms);

        uint256 pendingNonce = _approveMint(terms);
        VM.prank(OWNER);
        vault.setExecutor(address(0));

        VM.expectRevert(MandateVault.Unauthorized.selector);
        VM.prank(EXECUTOR);
        vault.executeMint(pendingNonce, terms);

        VM.expectRevert(MandateVault.Unauthorized.selector);
        VM.prank(EXECUTOR);
        vault.withdrawPosition(serial);

        VM.prank(OWNER);
        vault.withdrawPosition(serial);
        require(nft.ownerOf(serial) == OWNER, "owner can recover the position independently");
    }

    function testExecutorCannotChangeApprovedRange() public {
        MandateVault.MintTerms memory terms = _mintTerms();
        uint256 nonce = _approveMint(terms);
        terms.tickUpper += 60;

        VM.expectRevert(MandateVault.MintNotApproved.selector);
        VM.prank(EXECUTOR);
        vault.executeMint(nonce, terms);

        _assertMintReverted();
    }

    function testExecutorCannotExceedFeeCapOrUseExpiredApproval() public {
        MandateVault.MintTerms memory terms = _mintTerms();
        terms.deadline = block.timestamp + 1 minutes;
        uint256 nonce = _approveMint(terms);

        VM.expectRevert(MandateVault.FeeLimitExceeded.selector);
        VM.prank(EXECUTOR);
        vault.executeMint{value: 2 ether + 1 wei}(nonce, terms);

        VM.warp(terms.deadline + 1);
        VM.expectRevert(MandateVault.MintExpired.selector);
        VM.prank(EXECUTOR);
        vault.executeMint(nonce, terms);

        terms.deadline += 5 minutes;
        VM.expectRevert(MandateVault.MintNotApproved.selector);
        VM.prank(EXECUTOR);
        vault.executeMint(nonce, terms);

        _assertMintReverted();
    }

    function testExecutorCannotApproveOrMintWithoutOwner() public {
        MandateVault.MintTerms memory terms = _mintTerms();
        terms.amount0Desired = 1000;
        terms.amount1Desired = 1000;
        uint256 nonce = vault.mintNonce() + 1;

        VM.expectRevert(MandateVault.Unauthorized.selector);
        VM.prank(EXECUTOR);
        vault.approveMint(nonce, terms);

        VM.expectRevert(MandateVault.MintNotApproved.selector);
        VM.prank(EXECUTOR);
        vault.executeMint{value: 2 ether}(nonce, terms);

        _assertMintReverted();
    }

    function testFuzz_ExecutorCannotChangeApprovedSize(uint16 sizeChange, bool changeFirstToken) public {
        MandateVault.MintTerms memory terms = _mintTerms();
        uint256 nonce = _approveMint(terms);
        uint256 largerAmount = 101 + uint256(sizeChange) % 900;
        if (changeFirstToken) terms.amount0Desired = largerAmount;
        else terms.amount1Desired = largerAmount;

        VM.expectRevert(MandateVault.MintNotApproved.selector);
        VM.prank(EXECUTOR);
        vault.executeMint{value: 2 ether}(nonce, terms);

        _assertMintReverted();
    }

    function testOlderRequestCannotUseNewApprovalWithIdenticalTerms() public {
        MandateVault.MintTerms memory terms = _mintTerms();
        uint256 oldNonce = _approveMint(terms);
        VM.prank(EXECUTOR);
        vault.executeMint{value: 2 ether}(oldNonce, terms);
        uint256 newNonce = _approveMint(terms);

        VM.expectRevert(MandateVault.MintNotApproved.selector);
        VM.prank(EXECUTOR);
        vault.executeMint{value: 2 ether}(oldNonce, terms);

        VM.prank(EXECUTOR);
        uint256 serial = vault.executeMint{value: 2 ether}(newNonce, terms);
        require(serial == 2 && nft.ownerOf(serial) == address(vault), "only the new approval can mint again");
    }

    function testExecutorRotationInvalidatesPendingOwnerApprovalTransaction() public {
        MandateVault.MintTerms memory terms = _mintTerms();
        uint256 staleNonce = vault.mintNonce() + 1;
        VM.prank(OWNER);
        vault.setExecutor(address(0x1003));

        VM.expectRevert(MandateVault.InvalidMintNonce.selector);
        VM.prank(OWNER);
        vault.approveMint(staleNonce, terms);
        _assertMintReverted();
    }

    function testStaleHeartbeatBlocksRiskBeforeCheckAndPreservesOwnerExit() public {
        MandateVault.MintTerms memory terms = _mintTerms();
        uint256 nonce = _approveMint(terms);
        VM.prank(EXECUTOR);
        uint256 serial = vault.executeMint{value: 2 ether}(nonce, terms);
        uint256 pendingNonce = _approveMint(terms);
        VM.warp(vault.heartbeatDeadline());

        VM.expectRevert(MandateVault.HeartbeatInactive.selector);
        VM.prank(EXECUTOR);
        vault.executeMint{value: 2 ether}(pendingNonce, terms);
        VM.expectRevert(MandateVault.HeartbeatInactive.selector);
        VM.prank(EXECUTOR);
        vault.heartbeat();

        SCHEDULER.executeCheck();
        require(vault.approvedMint() == bytes32(0), "stale approval must be discarded");
        require(SCHEDULER.bookings() == 1, "a stale heartbeat ends scheduling");

        VM.prank(OWNER);
        vault.withdrawPosition(serial);
        require(nft.ownerOf(serial) == OWNER, "withdraw-only preserves owner recovery");
    }

    function testFreshHeartbeatReschedulesCheckForExtendedDeadline() public {
        uint256 firstCheck = vault.heartbeatCheckAt();
        VM.warp(firstCheck - 30 seconds);
        VM.prank(EXECUTOR);
        vault.heartbeat();
        uint256 nextDeadline = vault.heartbeatDeadline();

        VM.warp(firstCheck - 1);
        SCHEDULER.executeCheck();

        require(!vault.withdrawOnly(), "fresh heartbeat leaves risk enabled");
        require(vault.heartbeatCheckAt() == nextDeadline, "next check tracks the extended deadline");
        require(SCHEDULER.bookings() == 2, "book exactly one follow-up check");
    }

    function testScheduledCheckStopsStaleHeartbeatWhenEvmClockLags() public {
        VM.warp(vault.heartbeatCheckAt() - 1);
        require(!vault.withdrawOnly(), "the raw EVM clock still shows a fresh heartbeat");

        SCHEDULER.executeCheck();

        require(vault.withdrawOnly(), "the scheduled expiry has already elapsed");
        require(SCHEDULER.bookings() == 1, "the vault must not try to book the same expired check");
    }

    function testMissingScheduledCheckEventuallyDisablesRiskEvenWithFreshHeartbeat() public {
        uint256 firstCheck = vault.heartbeatCheckAt();
        VM.warp(firstCheck - 1);
        VM.prank(EXECUTOR);
        vault.heartbeat();

        VM.warp(firstCheck + 16 seconds);
        require(block.timestamp < vault.heartbeatDeadline(), "executor heartbeat is still fresh");
        require(vault.withdrawOnly(), "overdue scheduler disables new risks");
    }

    function testFollowUpBookingFailureDisablesRisk() public {
        uint256 firstCheck = vault.heartbeatCheckAt();
        VM.warp(firstCheck - 30 seconds);
        VM.prank(EXECUTOR);
        vault.heartbeat();
        SCHEDULER.rejectBooking();

        VM.warp(firstCheck);
        SCHEDULER.executeCheck();

        require(vault.withdrawOnly(), "failed follow-up booking disables risk");
        require(vault.heartbeatCheckAt() == 0, "failed booking cannot remain pending");
    }

    function testExecutorCannotCallSchedulerOrRestartAfterSilence() public {
        uint256 checkAt = vault.heartbeatCheckAt();
        uint256 epoch = vault.heartbeatEpoch();
        VM.warp(checkAt);

        VM.expectRevert(MandateVault.Unauthorized.selector);
        VM.prank(EXECUTOR);
        vault.checkHeartbeat(epoch, checkAt);
        VM.expectRevert(MandateVault.Unauthorized.selector);
        VM.prank(EXECUTOR);
        vault.startHeartbeat(HEARTBEAT_TIMEOUT);

        VM.prank(OWNER);
        vault.startHeartbeat(HEARTBEAT_TIMEOUT);
        VM.prank(address(vault));
        vault.checkHeartbeat(epoch, checkAt);
        require(!vault.withdrawOnly(), "an old scheduled callback cannot stop the new watchdog");
    }

    function testStartSkipsBusySecondsAndBlocksDuplicateBooking() public {
        VM.warp(vault.heartbeatDeadline());
        SCHEDULER.setFirstAvailable(block.timestamp + HEARTBEAT_TIMEOUT + 2);
        VM.prank(OWNER);
        vault.startHeartbeat(HEARTBEAT_TIMEOUT);
        require(vault.heartbeatCheckAt() == vault.heartbeatDeadline() + 2, "skip busy seconds");

        VM.expectRevert(MandateVault.HeartbeatAlreadyActive.selector);
        VM.prank(OWNER);
        vault.startHeartbeat(HEARTBEAT_TIMEOUT);
        require(SCHEDULER.bookings() == 2, "each epoch has one pending schedule");
    }

    function testReductionKeepsNftAndCollectedTokensInVault() public {
        MandateVault.ReductionTerms memory terms = _openPositionForReduction();
        uint256 nonce = _approveReduction(terms);

        VM.prank(EXECUTOR);
        MandateVault.ReductionResult memory result = vault.executeReduction(nonce, terms);

        require(result.remainingLiquidity == 40 && manager.positions(terms.serial).liquidity == 40, "remaining LP");
        require(result.amount0Decreased == 54 && result.amount1Decreased == 54, "burned principal");
        require(result.amount0Collected == 54 && result.amount1Collected == 54, "collected principal");
        require(token0.balanceOf(address(vault)) == 54 && token1.balanceOf(address(vault)) == 54, "vault gets proceeds");
        require(token0.balanceOf(OWNER) == 910 && token1.balanceOf(OWNER) == 910, "owner balances stay in place");
        require(token0.balanceOf(EXECUTOR) == 0 && token1.balanceOf(EXECUTOR) == 0, "executor receives no tokens");
        require(nft.ownerOf(terms.serial) == address(vault), "vault keeps the NFT");

        VM.expectRevert(MandateVault.ReductionNotApproved.selector);
        VM.prank(EXECUTOR);
        vault.executeReduction(nonce, terms);
    }

    function testOnlyOwnerCanWithdrawCollectedInventoryEvenAfterStaleHeartbeat() public {
        MandateVault.ReductionTerms memory terms = _openPositionForReduction();
        uint256 nonce = _approveReduction(terms);
        VM.prank(EXECUTOR);
        vault.executeReduction(nonce, terms);

        VM.expectRevert(MandateVault.Unauthorized.selector);
        VM.prank(EXECUTOR);
        vault.withdrawInventory(54, 54);

        VM.warp(vault.heartbeatDeadline());
        VM.prank(OWNER);
        vault.withdrawInventory(54, 54);
        require(token0.balanceOf(OWNER) == 964 && token1.balanceOf(OWNER) == 964, "owner recovers idle assets");
        require(token0.balanceOf(address(vault)) == 0 && token1.balanceOf(address(vault)) == 0, "withdrawal settles");
        require(nft.ownerOf(terms.serial) == address(vault), "owner can keep the remaining position in the vault");
    }

    function testReductionApprovalBindsSerialAndLiquidityUnits() public {
        MandateVault.ReductionTerms memory terms = _openPositionForReduction();
        uint256 nonce = _approveReduction(terms);
        terms.serial += 1;

        VM.expectRevert(MandateVault.ReductionNotApproved.selector);
        VM.prank(EXECUTOR);
        vault.executeReduction(nonce, terms);

        terms.serial -= 1;
        terms.liquidity += 1;
        VM.expectRevert(MandateVault.ReductionNotApproved.selector);
        VM.prank(EXECUTOR);
        vault.executeReduction(nonce, terms);

        _assertPositionUnchanged(terms.serial);
    }

    function testReductionRejectsAPositionFromAnotherFeeTier() public {
        MandateVault.ReductionTerms memory terms = _openPositionForReduction();
        manager.setPositionFee(terms.serial, 500);
        uint256 nonce = _approveReduction(terms);

        VM.expectRevert(MandateVault.InvalidPair.selector);
        VM.prank(EXECUTOR);
        vault.executeReduction(nonce, terms);

        _assertPositionUnchanged(terms.serial);
    }

    function testReductionCanRemoveAllLiquidityButCannotExceedPosition() public {
        MandateVault.ReductionTerms memory terms = _openPositionForReduction();
        terms.liquidity = 101;
        uint256 nonce = _approveReduction(terms);

        VM.expectRevert(MandateVault.InvalidReductionTerms.selector);
        VM.prank(EXECUTOR);
        vault.executeReduction(nonce, terms);
        _assertPositionUnchanged(terms.serial);

        terms.liquidity = 100;
        nonce = _approveReduction(terms);
        VM.prank(EXECUTOR);
        MandateVault.ReductionResult memory result = vault.executeReduction(nonce, terms);
        require(result.remainingLiquidity == 0, "full decrease clears liquidity");
        require(
            token0.balanceOf(address(vault)) == 90 && token1.balanceOf(address(vault)) == 90, "vault gets principal"
        );
        require(nft.ownerOf(terms.serial) == address(vault), "owner can still withdraw the empty NFT");
    }

    function testReductionDeadlineExpiresBeforeHeartbeat() public {
        MandateVault.ReductionTerms memory terms = _openPositionForReduction();
        terms.deadline = block.timestamp + 30 seconds;
        uint256 nonce = _approveReduction(terms);
        VM.warp(terms.deadline + 1);

        VM.expectRevert(MandateVault.ReductionExpired.selector);
        VM.prank(EXECUTOR);
        vault.executeReduction(nonce, terms);
        _assertPositionUnchanged(terms.serial);
    }

    function testCollectionMismatchRollsBackDecreaseAndRetainsApprovalForRetry() public {
        MandateVault.ReductionTerms memory terms = _openPositionForReduction();
        uint256 nonce = _approveReduction(terms);
        manager.setOutcome(MintPositionManager.Outcome.ShortCollection);

        VM.expectRevert(MandateVault.IncorrectReductionResult.selector);
        VM.prank(EXECUTOR);
        vault.executeReduction(nonce, terms);
        _assertPositionUnchanged(terms.serial);

        manager.setOutcome(MintPositionManager.Outcome.Success);
        VM.prank(EXECUTOR);
        MandateVault.ReductionResult memory result = vault.executeReduction(nonce, terms);
        require(result.remainingLiquidity == 40, "the original approval can be retried once");
    }

    function testStaleHeartbeatInvalidatesReductionAndOwnerCanStillWithdraw() public {
        MandateVault.ReductionTerms memory terms = _openPositionForReduction();
        uint256 nonce = _approveReduction(terms);
        VM.warp(vault.heartbeatDeadline());
        SCHEDULER.executeCheck();

        VM.expectRevert(MandateVault.HeartbeatInactive.selector);
        VM.prank(EXECUTOR);
        vault.executeReduction(nonce, terms);
        _assertPositionUnchanged(terms.serial);

        VM.prank(OWNER);
        vault.withdrawPosition(terms.serial);
        require(nft.ownerOf(terms.serial) == OWNER, "the owner can exit independently");
    }

    function testRangeChangeUsesOnlyCollectedAssetsAndKeepsBothNftsInCustody() public {
        MandateVault.RangeChangeTerms memory terms = _rangeTerms();
        token0.mint(address(vault), 40);
        uint256 nonce = _approveRangeChange(terms);
        VM.prank(EXECUTOR);
        uint256 replacement = vault.executeRangeChange{value: 2 ether}(nonce, terms);

        require(manager.positions(terms.exit.serial).liquidity == 0, "exit the whole old range");
        require(nft.ownerOf(terms.exit.serial) == address(vault) && nft.ownerOf(replacement) == address(vault));
        require(manager.positions(replacement).tickLower == -120 && manager.positions(replacement).tickUpper == 120);
        require(token0.balanceOf(address(vault)) == 50 && token1.balanceOf(address(vault)) == 10, "retain leftover assets");
        require(token0.balanceOf(OWNER) == 910 && token1.balanceOf(OWNER) == 910, "no additional owner funds");
        require(token0.allowance(address(vault), address(manager)) == 0 && token1.allowance(address(vault), address(manager)) == 0);
        require(address(vault).balance == 3 ether && EXECUTOR.balance == 8 ether, "refund unused HBAR");

        VM.expectRevert(MandateVault.RangeChangeNotApproved.selector);
        VM.prank(EXECUTOR);
        vault.executeRangeChange{value: 2 ether}(nonce, terms);
    }

    function testRangeChangeCannotSpendIdleBalanceOrRollPartOfThePosition() public {
        MandateVault.RangeChangeTerms memory terms = _rangeTerms();
        token0.mint(address(vault), 40);
        terms.entry.amount0Desired = 100;
        uint256 nonce = _approveRangeChange(terms);
        VM.expectRevert(MandateVault.InvalidRangeChange.selector);
        VM.prank(EXECUTOR);
        vault.executeRangeChange{value: 2 ether}(nonce, terms);
        _assertPositionUnchanged(terms.exit.serial);
        require(token0.balanceOf(address(vault)) == 40);

        terms.entry.amount0Desired = 50;
        terms.entry.amount0Min = 35;
        terms.entry.amount1Desired = 50;
        terms.entry.amount1Min = 35;
        terms.exit.liquidity = 60;
        terms.exit.amount0Min = 50;
        terms.exit.amount1Min = 50;
        nonce = _approveRangeChange(terms);
        VM.expectRevert(MandateVault.InvalidRangeChange.selector);
        VM.prank(EXECUTOR);
        vault.executeRangeChange{value: 2 ether}(nonce, terms);
        _assertPositionUnchanged(terms.exit.serial);
    }

    function testRangeChangeApprovalBindsTicksAndFailedMintRollsBackExit() public {
        MandateVault.RangeChangeTerms memory terms = _rangeTerms();
        uint256 nonce = _approveRangeChange(terms);
        terms.entry.tickUpper += 60;
        VM.expectRevert(MandateVault.RangeChangeNotApproved.selector);
        VM.prank(EXECUTOR);
        vault.executeRangeChange{value: 2 ether}(nonce, terms);

        terms.entry.tickUpper -= 60;
        manager.setOutcome(MintPositionManager.Outcome.RevertAfterMint);
        VM.expectRevert(MintPositionManager.MintFailed.selector);
        VM.prank(EXECUTOR);
        vault.executeRangeChange{value: 2 ether}(nonce, terms);
        _assertPositionUnchanged(terms.exit.serial);
        require(token0.balanceOf(address(vault)) == 0 && token1.balanceOf(address(vault)) == 0);
        require(vault.approvedRangeChange() != bytes32(0), "approval remains valid for an identical retry");

        VM.prank(OWNER);
        vault.setExecutor(address(0x1003));
        require(vault.approvedRangeChange() == bytes32(0), "executor rotation clears the approval");
    }

    function _setMandate(bool reduce, bool range, uint16 bps, uint32 perDay) private {
        VM.prank(OWNER);
        vault.setMandate(MandateVault.StandingMandate(reduce, range, bps, -600, 600, 2 ether, perDay, uint64(block.timestamp + 1 hours)));
    }

    function testMandateLetsExecutorReduceWithoutPerActionApproval() public {
        MandateVault.ReductionTerms memory terms = _openPositionForReduction();
        _setMandate(true, false, 6000, 2);

        VM.prank(EXECUTOR);
        MandateVault.ReductionResult memory result = vault.executeMandateReduction(terms);

        require(result.remainingLiquidity == 40, "sixty percent removed");
        require(token0.balanceOf(address(vault)) == 54 && token1.balanceOf(address(vault)) == 54, "vault gets proceeds");
        require(token0.balanceOf(EXECUTOR) == 0 && token1.balanceOf(EXECUTOR) == 0, "executor receives no tokens");
        require(nft.ownerOf(terms.serial) == address(vault), "vault keeps the NFT");
    }

    function testMandateBlocksWithdrawnPositionAndRevokedExecutor() public {
        MandateVault.ReductionTerms memory terms = _openPositionForReduction();
        _setMandate(true, false, 500, 1);
        terms.liquidity = 5;
        terms.amount0Min = 1;
        terms.amount1Min = 1;

        VM.prank(OWNER);
        vault.withdrawPosition(terms.serial);
        VM.expectRevert(MandateVault.PositionOutsideCustody.selector);
        VM.prank(EXECUTOR);
        vault.executeMandateReduction(terms);

        VM.prank(OWNER);
        vault.setExecutor(address(0));
        VM.expectRevert(MandateVault.Unauthorized.selector);
        VM.prank(EXECUTOR);
        vault.executeMandateReduction(terms);
        require(manager.positions(terms.serial).liquidity == 100);
        require(vault.mandateActionsToday() == 0);
    }

    function testMandateRejectsOversizedReductionAndDailyLimit() public {
        MandateVault.ReductionTerms memory terms = _openPositionForReduction();
        _setMandate(true, false, 3000, 1);

        VM.expectRevert(MandateVault.OutsideMandate.selector);
        VM.prank(EXECUTOR);
        vault.executeMandateReduction(terms);

        terms.liquidity = 30;
        terms.amount0Min = 20;
        terms.amount1Min = 20;
        VM.prank(EXECUTOR);
        vault.executeMandateReduction(terms);

        terms.liquidity = 10;
        terms.amount0Min = 5;
        terms.amount1Min = 5;
        VM.expectRevert(MandateVault.OutsideMandate.selector);
        VM.prank(EXECUTOR);
        vault.executeMandateReduction(terms);
    }

    function testActionsOutsideTheMandateStillNeedOwnerApproval() public {
        MandateVault.RangeChangeTerms memory terms = _rangeTerms();
        _setMandate(true, false, 10000, 5);

        VM.expectRevert(MandateVault.OutsideMandate.selector);
        VM.prank(EXECUTOR);
        vault.executeMandateRangeChange{value: 2 ether}(terms);

        VM.expectRevert(MandateVault.Unauthorized.selector);
        vault.executeMandateReduction(terms.exit);
    }

    function testMandateRangeChangeStaysInsideTickLimits() public {
        MandateVault.RangeChangeTerms memory terms = _rangeTerms();
        _setMandate(false, true, 0, 5);

        VM.prank(EXECUTOR);
        uint256 replacement = vault.executeMandateRangeChange{value: 2 ether}(terms);
        require(manager.positions(replacement).tickLower == -120 && nft.ownerOf(replacement) == address(vault));

        MandateVault.RangeChangeTerms memory wide = terms;
        wide.exit.serial = replacement;
        wide.entry.tickLower = -900;
        VM.expectRevert(MandateVault.OutsideMandate.selector);
        VM.prank(EXECUTOR);
        vault.executeMandateRangeChange{value: 2 ether}(wide);
    }

    function testPauseAndExpiryEndTheMandate() public {
        MandateVault.ReductionTerms memory terms = _openPositionForReduction();
        _setMandate(true, true, 10000, 5);

        VM.warp(block.timestamp + 61);
        VM.prank(EXECUTOR);
        vault.heartbeat();
        VM.prank(OWNER);
        vault.clearMandate();
        VM.expectRevert(MandateVault.OutsideMandate.selector);
        VM.prank(EXECUTOR);
        vault.executeMandateReduction(terms);

        _setMandate(true, true, 10000, 5);
        VM.prank(OWNER);
        vault.setExecutor(address(0));
        (bool autoReduce,,,,,,,) = vault.mandate();
        require(!autoReduce, "revoking the executor clears the mandate");
    }

    function _rangeTerms() private returns (MandateVault.RangeChangeTerms memory) {
        MandateVault.ReductionTerms memory exit = _openPositionForReduction();
        exit.liquidity = 100;
        exit.amount0Min = 85;
        exit.amount1Min = 85;
        MandateVault.MintTerms memory entry = _mintTerms();
        entry.tickLower = -120;
        entry.tickUpper = 120;
        entry.amount0Desired = 90;
        entry.amount1Desired = 90;
        entry.amount0Min = 75;
        entry.amount1Min = 75;
        return MandateVault.RangeChangeTerms(exit, entry);
    }

    function _approveRangeChange(MandateVault.RangeChangeTerms memory terms) private returns (uint256 nonce) {
        nonce = vault.rangeChangeNonce() + 1;
        VM.prank(OWNER);
        vault.approveRangeChange(nonce, terms);
    }

    function _openPositionForReduction() private returns (MandateVault.ReductionTerms memory) {
        MandateVault.MintTerms memory terms = _mintTerms();
        uint256 nonce = _approveMint(terms);
        VM.prank(EXECUTOR);
        uint256 serial = vault.executeMint{value: 2 ether}(nonce, terms);
        return MandateVault.ReductionTerms(serial, 60, 50, 50, terms.deadline);
    }

    function _approveReduction(MandateVault.ReductionTerms memory terms) private returns (uint256 nonce) {
        nonce = vault.reductionNonce() + 1;
        VM.prank(OWNER);
        vault.approveReduction(nonce, terms);
    }

    function _assertPositionUnchanged(uint256 serial) private view {
        require(manager.positions(serial).liquidity == 100, "keep all existing liquidity");
        require(token0.balanceOf(OWNER) == 910 && token1.balanceOf(OWNER) == 910, "keep owner balances");
        require(nft.ownerOf(serial) == address(vault), "keep vault custody");
    }

    function _mintTerms() private view returns (MandateVault.MintTerms memory) {
        return MandateVault.MintTerms({
            tickLower: -60,
            tickUpper: 60,
            amount0Desired: 100,
            amount1Desired: 100,
            amount0Min: 80,
            amount1Min: 80,
            maxHbarFee: 2 ether,
            deadline: block.timestamp + 5 minutes
        });
    }

    function _approveMint(MandateVault.MintTerms memory terms) private returns (uint256 nonce) {
        nonce = vault.mintNonce() + 1;
        VM.prank(OWNER);
        vault.approveMint(nonce, terms);
    }

    function _assertMintReverted() private view {
        require(token0.balanceOf(OWNER) == 1000 && token1.balanceOf(OWNER) == 1000, "keep the owner's capital");
        require(token0.balanceOf(address(vault)) == 0 && token1.balanceOf(address(vault)) == 0, "no trapped tokens");
        require(token0.allowance(address(vault), address(manager)) == 0, "no outstanding token0 allowance");
        require(token1.allowance(address(vault), address(manager)) == 0, "no outstanding token1 allowance");
        require(nft.ownerOf(1) == address(0), "no position survives the revert");
        require(EXECUTOR.balance == 10 ether, "executor retains the HBAR provided for the mint");
        require(address(vault).balance == 3 ether, "vault keeps its existing HBAR");
    }
}

contract TestHeartbeatScheduler is IHeartbeatScheduler {
    Vm private constant VM = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));

    address private target;
    bytes private checkData;
    uint256 private firstAvailable;
    bool private reject;
    uint256 public bookings;

    function setFirstAvailable(uint256 second) external {
        firstAvailable = second;
    }

    function rejectBooking() external {
        reject = true;
    }

    function hasScheduleCapacity(uint256 expirySecond, uint256) external view returns (bool) {
        return expirySecond > block.timestamp && expirySecond >= firstAvailable;
    }

    function scheduleCall(address to, uint256, uint256, uint64 value, bytes calldata data)
        external
        returns (int64, address)
    {
        require(to == msg.sender && value == 0, "the vault schedules a zero-value self-call");
        if (reject) return (1, address(0));
        ++bookings;
        target = to;
        checkData = data;
        return (22, address(0x654));
    }

    function executeCheck() external {
        address vault = target;
        bytes memory data = checkData;
        VM.prank(vault);
        (bool success,) = vault.call(data);
        require(success, "scheduled callback failed");
    }
}

contract MintToken is IVaultToken {
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;

    function mint(address account, uint256 amount) external {
        balanceOf[account] += amount;
    }

    function approve(address spender, uint256 amount) external returns (bool) {
        allowance[msg.sender][spender] = amount;
        return true;
    }

    function transfer(address recipient, uint256 amount) external returns (bool) {
        _transfer(msg.sender, recipient, amount);
        return true;
    }

    function transferFrom(address sender, address recipient, uint256 amount) external returns (bool) {
        allowance[sender][msg.sender] -= amount;
        _transfer(sender, recipient, amount);
        return true;
    }

    function _transfer(address sender, address recipient, uint256 amount) private {
        balanceOf[sender] -= amount;
        balanceOf[recipient] += amount;
    }
}

contract MintPositionNft is ILiquidityPositionNft {
    mapping(uint256 => address) public ownerOf;
    uint256 private nextSerial = 1;

    function mint(address recipient) external returns (uint256 serial) {
        serial = nextSerial++;
        ownerOf[serial] = recipient;
    }

    function transferFrom(address sender, address recipient, uint256 serial) external {
        require(msg.sender == sender && ownerOf[serial] == sender, "only the holder can transfer");
        ownerOf[serial] = recipient;
    }
}

contract MintPositionManager is ISaucerSwapPositionManager {
    enum Outcome {
        Success,
        RevertAfterMint,
        WrongRecipient,
        ShortCollection
    }

    error MintFailed();

    MintPositionNft private immutable NFT;
    Outcome private outcome;
    mapping(uint256 => Position) private poolPositions;

    constructor(MintPositionNft nft) {
        NFT = nft;
    }

    function setOutcome(Outcome outcome_) external {
        outcome = outcome_;
    }

    function setPositionFee(uint256 serial, uint24 fee) external {
        poolPositions[serial].fee = fee;
    }

    function positions(uint256 serial) external view returns (Position memory) {
        return poolPositions[serial];
    }

    function mint(MintParams calldata params)
        external
        payable
        returns (uint256 serial, uint128 liquidity, uint256 amount0, uint256 amount1)
    {
        require(msg.value >= 1 ether, "mint fee");
        amount0 = params.amount0Desired - 10;
        amount1 = params.amount1Desired - 10;
        require(IVaultToken(params.token0).transferFrom(msg.sender, address(this), amount0));
        require(IVaultToken(params.token1).transferFrom(msg.sender, address(this), amount1));
        address recipient = outcome == Outcome.WrongRecipient ? address(0x1002) : params.recipient;
        serial = NFT.mint(recipient);
        if (outcome == Outcome.RevertAfterMint) revert MintFailed();
        liquidity = 100;
        Position storage position = poolPositions[serial];
        position.token0 = params.token0;
        position.token1 = params.token1;
        position.fee = params.fee;
        position.tickLower = params.tickLower;
        position.tickUpper = params.tickUpper;
        position.liquidity = liquidity;
    }

    function decreaseLiquidity(DecreaseLiquidityParams calldata params) external payable returns (uint256, uint256) {
        require(NFT.ownerOf(params.tokenSN) == msg.sender, "only the position owner can decrease");
        Position storage position = poolPositions[params.tokenSN];
        uint128 returnedAmount = (params.liquidity * 90) / 100;
        require(returnedAmount >= params.amount0Min && returnedAmount >= params.amount1Min, "slippage");
        position.liquidity -= params.liquidity;
        position.tokensOwed0 += returnedAmount;
        position.tokensOwed1 += returnedAmount;
        return (returnedAmount, returnedAmount);
    }

    function collect(CollectParams calldata params) external payable returns (uint256 amount0, uint256 amount1) {
        require(NFT.ownerOf(params.tokenSN) == msg.sender, "only the position owner can collect");
        Position storage position = poolPositions[params.tokenSN];
        amount0 = position.tokensOwed0;
        amount1 = position.tokensOwed1;
        position.tokensOwed0 = 0;
        position.tokensOwed1 = 0;
        uint256 paid0 = outcome == Outcome.ShortCollection ? amount0 - 1 : amount0;
        require(IVaultToken(position.token0).transfer(params.recipient, paid0));
        require(IVaultToken(position.token1).transfer(params.recipient, amount1));
    }

    function refundETH() external payable {
        (bool sent,) = msg.sender.call{value: msg.value - 1 ether}("");
        require(sent, "refund failed");
    }

    function multicall(bytes[] calldata calls) external payable returns (bytes[] memory results) {
        results = new bytes[](calls.length);
        for (uint256 i; i < calls.length; i++) {
            (bool success, bytes memory result) = address(this).delegatecall(calls[i]);
            if (!success) {
                assembly ("memory-safe") {
                    revert(add(result, 0x20), mload(result))
                }
            }
            results[i] = result;
        }
    }
}
