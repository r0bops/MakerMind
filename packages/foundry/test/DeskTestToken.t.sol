// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {DeskTestToken} from "../contracts/DeskTestToken.sol";

contract Spender {
    function pull(DeskTestToken token, address from, uint256 amount) external { token.transferFrom(from, address(this), amount); }
    function tryMint(DeskTestToken token) external { token.mint(address(this), 1); }
}

contract DeskTestTokenTest {
    function testOnlyTheMinterMintsAndAllowancesAreSpent() public {
        DeskTestToken token = new DeskTestToken("MakerMind USD", "mUSD");
        token.mint(address(this), 1_000e6);
        require(token.totalSupply() == 1_000e6 && token.balanceOf(address(this)) == 1_000e6, "mint");
        Spender spender = new Spender();
        token.approve(address(spender), 400e6);
        spender.pull(token, address(this), 400e6);
        require(token.balanceOf(address(spender)) == 400e6 && token.allowance(address(this), address(spender)) == 0, "allowance");
        try spender.tryMint(token) { revert("minted"); } catch {}
        try spender.pull(token, address(this), 1) { revert("pulled"); } catch {}
    }
}
