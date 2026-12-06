#!/usr/bin/env bash
set -euo pipefail

if [[ $# -ne 1 ]]; then
  echo 'Usage: bash packages/decision/build-bridge-tokens.sh <new-artifact-directory>' >&2
  exit 1
fi

forge_binary=${MAKERMIND_FORGE_BIN:-forge}
output_dir=$1
source_dir=$(mktemp -d)
trap 'rm -rf -- "$source_dir"' EXIT

scaffold_revision=9bda040d6ba377766696e3c96c7b98e893dfacee
scaffold_source="https://raw.githubusercontent.com/hedera-dev/scaffold-hbar/$scaffold_revision/packages/foundry/contracts"

fetch_contract() {
  local path=$1 expected=$2 target="$source_dir/contracts/$1"
  mkdir -p -- "$(dirname -- "$target")"
  curl -fsSL --retry 2 --max-time 30 "$scaffold_source/$path" -o "$target"
  if [[ $(git hash-object -- "$target") != "$expected" ]]; then
    echo "Unexpected Scaffold HBAR source: $path" >&2
    exit 1
  fi
}

fetch_library() {
  local slug=$1 revision=$2 target="$source_dir/lib/$3"
  mkdir -p -- "$target"
  curl -fsSL --retry 2 --max-time 90 "https://codeload.github.com/$slug/tar.gz/$revision" |
    tar -xz --strip-components=1 -C "$target"
}

fetch_contract layerzero/MyOFT.sol 1e7eec4756fb7f45343fae5beb98ce9f1affcf77
fetch_contract layerzero/hts/MyHTSConnectorOFT.sol 339d4d4a07e0bc0679f1bfce2affd6532b6a2612
fetch_contract layerzero/hts/HTSConnector.sol e966cb39c697384cecbc62985f7f7da7955e368f
fetch_contract hedera/HederaResponseCodes.sol fd66d3000eb55ac452cff048c478909b9c1e709a
fetch_contract hedera/HederaTokenService.sol 8002d255bc4ea65aa0699b2bc0e2865aaa7ed348
fetch_contract hedera/IHederaTokenService.sol c3ad7470e0fa1526c8ea81b8657d65263f1745f0
fetch_contract hedera/KeyHelper.sol 4850b6e00ac9471a815356af1c49410c11bc74fd

fetch_library LayerZero-Labs/LayerZero-v2 9c741e7f9790639537b1710a203bcdfd73b0b9ac layerzero
fetch_library OpenZeppelin/openzeppelin-contracts 5fd1781b1454fd1ef8e722282f86f9293cacf256 openzeppelin
fetch_library OpenZeppelin/openzeppelin-contracts-upgradeable 7bf4727aacdbfaa0f36cbd664654d0c9e1dc52bf openzeppelin-upgradeable
fetch_library gnsps/solidity-bytes-utils f4413cd6137b78403e3a1156bee6aceab46b46fa solidity-bytes-utils

# Keep the HTS connector at OFT's six shared decimals, inside HTS's signed int64 supply range.
perl -pi -e 's/HTS_DECIMALS = 18;/HTS_DECIMALS = 6;/' "$source_dir/contracts/layerzero/hts/HTSConnector.sol"

cat > "$source_dir/foundry.toml" <<'CONFIG'
[profile.default]
src = "contracts"
libs = ["lib"]
out = "out"
solc_version = "0.8.24"
evm_version = "paris"
optimizer = true
optimizer_runs = 200
auto_detect_remappings = false
CONFIG

cat > "$source_dir/remappings.txt" <<'CONFIG'
@openzeppelin/contracts/=lib/openzeppelin/contracts/
@openzeppelin/contracts-upgradeable/=lib/openzeppelin-upgradeable/contracts/
@layerzerolabs/lz-evm-protocol-v2/=lib/layerzero/packages/layerzero-v2/evm/protocol/
@layerzerolabs/lz-evm-messagelib-v2/=lib/layerzero/packages/layerzero-v2/evm/messagelib/
@layerzerolabs/lz-evm-oapp-v2/=lib/layerzero/packages/layerzero-v2/evm/oapp/
solidity-bytes-utils/=lib/solidity-bytes-utils/
CONFIG

"$forge_binary" build --root "$source_dir"
mkdir -- "$output_dir"
cp -- "$source_dir/out/MyOFT.sol/MyOFT.json" "$source_dir/out/MyHTSConnectorOFT.sol/MyHTSConnectorOFT.json" "$output_dir/"
