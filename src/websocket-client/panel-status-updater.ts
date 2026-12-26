import type { Logger } from 'homebridge';
import type { PanelStatusSensorId } from '../device-id';
import { runIsolated } from '../isolation';
import type { KseniaDevice, KseniaSensor } from '../types';
import type { SystemTemperatureData, WebSocketClientState } from './types';

interface PanelStatusUpdaterDeps {
    state: WebSocketClientState;
    log: Logger;
    emitDeviceDiscovered: (device: KseniaDevice) => void;
    emitDeviceStatusUpdate: (device: KseniaDevice) => void;
}

interface Reading {
    active: boolean;
    codes: string[];
}

interface PanelStatusSensor {
    id: PanelStatusSensorId;
    name: string;
    description: string;
    /** `undefined`: the entry says nothing (usable) about this sensor. */
    read: (system: SystemTemperatureData) => Reading | undefined;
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

function fromList(field: 'ALARM' | 'TAMPER' | 'FAULT', only?: readonly string[]): PanelStatusSensor['read'] {
    return (system) => {
        const listed = readCodes(system[field]);
        if (!listed) return undefined;
        const codes = only ? listed.filter((code) => only.includes(code)) : listed;
        return { active: codes.length > 0, codes };
    };
}

/** `ARM.S`: `D` is disarmed; any other code is an armed state (`P` is partial). */
function readArmed(system: SystemTemperatureData): Reading | undefined {
    const arm = system.ARM;
    if (typeof arm !== 'object' || arm === null) return undefined;
    const state = (arm as { S?: unknown }).S;
    if (typeof state !== 'string' || state.trim() === '') return undefined;
    const code = state.trim();
    return { active: code !== 'D', codes: [code] };
}

/** `*_MEM` lists are the latched memory of past events and are not read. */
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

function sameCodes(a: readonly string[], b: readonly string[]): boolean {
    return a.length === b.length && a.every((code) => b.includes(code));
}

/**
 * Read-only contact sensors for the state of the panel itself (opt-in,
 * `exposePanelStatus`), from the same `STATUS_SYSTEM` entries the panel
 * temperatures come from. `value` 1 (contact open) means the condition is on.
 */
export class PanelStatusUpdater {
    /** Sensors reported since the current sync started. */
    private readonly reportedThisSync = new Set<string>();

    constructor(private readonly deps: PanelStatusUpdaterDeps) {}

    /** A new sync (login) starts: every sensor is announced again at its first reading, changed or not. */
    public startSync(): void {
        this.reportedThisSync.clear();
    }

    public updatePanelStatus(entries: readonly SystemTemperatureData[]): void {
        for (const system of entries) {
            for (const sensor of PANEL_STATUS_SENSORS) {
                runIsolated(this.deps.log, `Panel status ${sensor.id}`, () => {
                    const reading = sensor.read(system);
                    if (reading) this.apply(sensor, reading);
                });
            }
        }
    }

    private apply(sensor: PanelStatusSensor, { active, codes }: Reading): void {
        const { devices } = this.deps.state;
        const value = active ? 1 : 0;
        const known = devices.get(sensor.id);
        let device: KseniaSensor;
        let changed = true;
        if (known?.type === 'sensor') {
            device = known;
            changed = device.status.value !== value || !sameCodes(device.status.codes ?? [], codes);
            if (changed) {
                device.status.value = value;
                device.status.codes = codes;
            }
        } else {
            device = {
                id: sensor.id,
                type: 'sensor',
                name: sensor.name,
                description: sensor.description,
                status: { sensorType: 'contact', value, unit: '', codes },
            };
            devices.set(sensor.id, device);
        }
        const firstOfSync = !this.reportedThisSync.has(sensor.id);
        this.reportedThisSync.add(sensor.id);
        if (firstOfSync) this.deps.emitDeviceDiscovered(device);
        if (firstOfSync || changed) this.deps.emitDeviceStatusUpdate(device);
    }
}
