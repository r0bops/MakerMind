import { createHash, randomBytes } from 'node:crypto';

const invite = randomBytes(32).toString('hex');
const digest = createHash('sha256').update(invite).digest('hex');
console.log('Add to MAKERMIND_JUDGE_INVITE_HASHES:', digest);
console.log('Private judge link path:', '/desk/wallet#invite=' + invite);
