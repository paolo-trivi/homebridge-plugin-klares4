import type { Logger } from 'homebridge';
import type { PanelStatusSensorId } from '../device-id';
import { runIsolated } from '../isolation';
import { PanelSensorPublisher, type PanelSensorPublisherDeps } from './panel-sensor-publisher';
import type { SystemTemperatureData } from './types';

interface PanelStatusUpdaterDeps extends PanelSensorPublisherDeps {
    log: Logger;
}

export interface PanelStatusReading {
    active: boolean;
    codes: string[];
}

interface PanelStatusSensor {
    id: PanelStatusSensorId;
    name: string;
    description: string;
    /** `undefined`: the entry says nothing (usable) about this sensor. */
    read: (system: SystemTemperatureData) => PanelStatusReading | undefined;
}

/**
 * The codes of an `ALARM` / `TAMPER` / `FAULT` list, or `undefined` when the
 * field is absent or cannot be read: a realtime entry carries only the fields
 * that changed, so silence is "no change", never "all clear".
 */
function readCodes(value: unknown): string[] | undefined {
    if (!Array.isArray(value)) return undefined;
    const codes = value
        .filter((code): code is string => typeof code === 'string')
        .map((code) => code.trim())
        .filter((code) => code !== '');
    // Something is listed, but nothing readable: not a proof of either state.
    if (value.length > 0 && codes.length === 0) return undefined;
    return [...new Set(codes)];
}

type ListField = 'ALARM' | 'TAMPER' | 'FAULT';

export function fromList(field: ListField | `${ListField}_MEM`, only?: readonly string[]): PanelStatusSensor['read'] {
    return (system) => {
        const listed = readCodes(system[field]);
        if (!listed) return undefined;
        const codes = only ? listed.filter((code) => only.includes(code)) : listed;
        return { active: codes.length > 0, codes };
    };
}

export function readArmCode(system: SystemTemperatureData): string | undefined {
    const arm = system.ARM;
    if (typeof arm !== 'object' || arm === null) return undefined;
    const state = (arm as { S?: unknown }).S;
    if (typeof state !== 'string' || state.trim() === '') return undefined;
    return state.trim();
}

/** `ARM.S`: `D` is disarmed; any other code is an armed state (`P` is partial). */
function readArmed(system: SystemTemperatureData): PanelStatusReading | undefined {
    const code = readArmCode(system);
    return code === undefined ? undefined : { active: code !== 'D', codes: [code] };
}

/** `*_MEM` lists are the latched memory of past events: see `PanelDetailsUpdater`. */
const PANEL_STATUS_SENSORS: readonly PanelStatusSensor[] = [
    { id: 'sensor_system_armed', name: 'Centrale Inserita', description: 'Stato di inserimento della centrale', read: readArmed },
    { id: 'sensor_system_alarm', name: 'Allarme in Corso', description: 'Allarme in corso sulla centrale', read: fromList('ALARM') },
    { id: 'sensor_system_tamper', name: 'Manomissione Centrale', description: 'Manomissioni segnalate dalla centrale', read: fromList('TAMPER') },
    { id: 'sensor_system_fault', name: 'Guasto Centrale', description: 'Guasti segnalati dalla centrale', read: fromList('FAULT') },
    {
        id: 'sensor_system_mains', name: 'Assenza Rete Elettrica', description: 'Alimentazione di rete della centrale',
        read: fromList('FAULT', ['PS_MISS']),
    },
    {
        id: 'sensor_system_battery', name: 'Problema Batteria Centrale', description: 'Batteria e caricabatteria della centrale',
        read: fromList('FAULT', ['LOW_BATT', 'BAD_BATT', 'PS_FAULT']),
    },
    {
        id: 'sensor_system_connection', name: 'Problema Connessione Centrale', description: 'Rete, Internet e GSM della centrale',
        read: fromList('FAULT', ['LAN_ETH', 'REM_ETH', 'MOBILE']),
    },
];

/**
 * Read-only contact sensors for the state of the panel itself (opt-in,
 * `exposePanelStatus`), from the same `STATUS_SYSTEM` entries the panel
 * temperatures come from. `value` 1 (contact open) means the condition is on.
 */
export class PanelStatusUpdater {
    private readonly publisher: PanelSensorPublisher;

    constructor(private readonly deps: PanelStatusUpdaterDeps) {
        this.publisher = new PanelSensorPublisher(deps);
    }

    public startSync(): void {
        this.publisher.startSync();
    }

    public updatePanelStatus(entries: readonly SystemTemperatureData[]): void {
        for (const system of entries) {
            for (const sensor of PANEL_STATUS_SENSORS) {
                runIsolated(this.deps.log, `Panel status ${sensor.id}`, () => {
                    const reading = sensor.read(system);
                    if (reading) this.publisher.publish(sensor, { value: reading.active ? 1 : 0, codes: reading.codes });
                });
            }
        }
    }
}
