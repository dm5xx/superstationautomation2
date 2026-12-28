'use strict';
const { NotFoundError } = require('../model/Issues');
const { RefusedError } = require('../exec/RefusedError');

/**
 * Takes a FlexRadio in or out of service (user decision 2026-12-28). Out of service = no connection, no rules and no
 * TX source, so a radio that is switched off on purpose does not block the devices it shares with other radios. A
 * radio in service that is lost unexpectedly still blocks them (TX state unknown).
 * Refused while the radio transmits or SSA² holds its interlock: both protections would end with the connection.
 */
class RadioService {
  /**
   * @param {{config:import('../ConfigService').ConfigService, radios:import('./FlexRegistry').FlexRegistry,
   *          interlocks:import('./InterlockCoordinator').InterlockCoordinator, programs:import('./ProgramMemory').ProgramMemory, log:import('../ports').IRunLog,
   *          clock:import('../ports').IClock, onLogError?:(e:Error)=>void}} deps
   */
  constructor({ config, radios, interlocks, programs, log, clock, onLogError = () => {} }) {
    Object.assign(this, { config, radios, interlocks, programs, log, clock, onLogError });
  }

  async setInService(radioId, enabled, { user }) {
    let changed = false;
    await this.config.update((cfg) => {
      const r = cfg.flexRadios.find((x) => x.id === radioId);
      if (!r) throw new NotFoundError(`Flex radio "${radioId}" does not exist`);
      if (r.enabled === enabled) return false;
      if (!enabled) this.#assertQuiet(r);
      r.enabled = enabled;
      changed = true;
      return true;
    }, { user, action: 'flex-service' });
    if (changed) {
      this.log.append({ t: new Date(this.clock.now()).toISOString(), title: 'Flex radios', event: 'flex-service', user, radio: radioId, enabled })
        .catch(this.onLogError);
    }
    return { id: radioId, enabled };
  }

  /** The listener rules of this radio follow one operating program (multiFLEX); clientId null = all programs. */
  async setProgram(radioId, clientId, { user }) {
    let program = null;
    let changed = false;
    await this.config.update((cfg) => {
      const r = cfg.flexRadios.find((x) => x.id === radioId);
      if (!r) throw new NotFoundError(`Flex radio "${radioId}" does not exist`);
      if (clientId !== null) {
        program = [...this.programs.of(radioId), r.program].find((p) => p && p.clientId === clientId);
        if (!program) throw new NotFoundError(`${r.name}: this program was never seen on the radio`);
      }
      if ((r.program && r.program.clientId) === clientId) return false;
      r.program = program;
      changed = true;
      return true;
    }, { user, action: 'flex-program' });
    if (changed) {
      this.log.append({
        t: new Date(this.clock.now()).toISOString(), title: 'Flex radios', event: 'flex-program', user, radio: radioId,
        reason: program ? `rules follow "${program.name}"` : 'rules follow all programs',
      }).catch(this.onLogError);
    }
    return { id: radioId, program };
  }

  #assertQuiet(radio) {
    const info = this.radios.info(radio.id);
    if (info && info.transmitting) {
      throw new RefusedError(`${radio.name} transmits; take it out of service when the transmission has ended`, { code: 'tx' });
    }
    if (this.interlocks.holders(radio.id) > 0 || (info && info.ssaReady === false)) {
      throw new RefusedError(`SSA² is switching for ${radio.name}; try again when the chain has ended`, { code: 'busy' });
    }
  }
}

module.exports = { RadioService };
