import { publicDeskRegistrations } from '../../decision/desk-agent-connection.mjs';

export function readDeskRegistrations() {
  try { return publicDeskRegistrations(); }
  catch (error) {
    console.error('Public desk registrations unavailable:', error.code ?? error.name);
    return null;
  }
}
