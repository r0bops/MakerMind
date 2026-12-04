#!/usr/bin/env zsh
set -eu
export MAKERMIND_RHC_RPC_URL=${MAKERMIND_RHC_RPC_URL:-https://robinhood-testnet.drpc.org}
if [[ -z ${MAKERMIND_EXECUTOR_KEY:-} ]]; then
  read -rs 'MAKERMIND_EXECUTOR_KEY?Hedera publisher key: '
  print
fi
export MAKERMIND_EXECUTOR_KEY
exec node "${0:A:h}/publish-uniswap-mint.mjs" submit
