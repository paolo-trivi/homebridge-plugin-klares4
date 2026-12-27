import type { Logger } from 'homebridge';
import { partitionSensorId, type PanelDetailSensorId } from '../device-id';
import { rawItemId, runIsolated } from '../isolation';
import { parseFloatInRange } from '../websocket/device-state-projector';
import { fromList, type PanelStatusReading, readArmCode } from './panel-status-updater';
import { PanelSensorPublisher, type PanelSensorPublisherDeps } from './panel-sensor-publisher';
import type { RealtimeStatusData, SystemTemperatureData } from './types';

/** Realtime types registered in addition to the base list, only with `exposePanelDetails`. */
export const PANEL_DETAIL_TYPES = ['STATUS_PANEL', 'STATUS_CONNECTION', 'STATUS_PARTITIONS'] as const;

/** Reads the panel may refuse without any consequence for the synchronization. */
export type PanelDetailRead = 'PARTITIONS' | 'STATUS_FAULTS' | 'STATUS_TAMPERS';

interface PanelDetailsDeps extends PanelSensorPublisherDeps {
    log: Logger;
    /** Asks the panel which peripheral or zone is behind a fault or a tamper. */
    requestRead: (type: PanelDetailRead) => void;
}

interface SystemSensor {
    id: PanelDetailSensorId;
    name: string;
    description: string;
    read: (system: SystemTemperatureData) => PanelStatusReading | undefined;
}

/** `T`, `T_IN`, `T_OUT` is the full arming, `P`, `P_IN`, `P_OUT` the partial one (`_IN`, `_OUT`: delay running). */
function readArming(letter: 'T' | 'P'): SystemSensor['read'] {
    return (system) => {
        const code = readArmCode(system);
        if (code === undefined || !/^(?:D|[TP](?:_IN|_OUT)?)$/.test(code)) return undefined;
        return { active: code.startsWith(letter), codes: [code] };
    };
}

const SYSTEM_SENSORS: readonly SystemSensor[] = [
    { id: 'sensor_system_armed_total', name: 'Inserimento Totale', description: 'Centrale inserita del tutto', read: readArming('T') },
    { id: 'sensor_system_armed_partial', name: 'Inserimento Parziale', description: 'Centrale inserita in parte', read: readArming('P') },
    { id: 'sensor_system_alarm_memory', name: 'Memoria Allarme', description: 'Allarmi passati da azzerare', read: fromList('ALARM_MEM') },
    { id: 'sensor_system_tamper_memory', name: 'Memoria Manomissione', description: 'Manomissioni passate da azzerare', read: fromList('TAMPER_MEM') },
    { id: 'sensor_system_fault_memory', name: 'Memoria Guasto', description: 'Guasti passati da azzerare', read: fromList('FAULT_MEM') },
    { id: 'sensor_system_sim', name: 'Problema SIM Centrale', description: 'Scadenza e credito della SIM', read: fromList('FAULT', ['SIM_DATE', 'SIM_CRE']) },
];

/** The measured voltage moves by a tenth all the time: smaller changes are not published. */
const VOLTAGE_STEP = 0.2;
const MAX_DETAILS = 20;

function record(value: unknown): Record<string, unknown> {
    return typeof value === 'object' && value !== null ? value as Record<string, unknown> : {};
}

function text(value: unknown): string | undefined {
    return typeof value === 'string' && value.trim() !== '' ? value.trim() : undefined;
}

/**
 * Read-only detail of the state of the panel (opt-in, `exposePanelDetails`):
 * kind of arming, memories, SIM, cloud, partitions, voltages, and in the log
 * the peripheral behind a fault or a tamper. An absent or unknown value is
 * "no change", as in `PanelStatusUpdater`.
 */
export class PanelDetailsUpdater {
    private readonly publisher: PanelSensorPublisher;
    private readonly partitionNames = new Map<string, string>();
    /** Last non-empty `FAULT` / `TAMPER` list asked about, so each change asks once. */
    private readonly askedAbout = new Map<'FAULT' | 'TAMPER', string>();
    private readonly lastDetail = new Map<string, string>();

    constructor(private readonly deps: PanelDetailsDeps) {
        this.publisher = new PanelSensorPublisher(deps);
    }

    public startSync(): void {
        this.publisher.startSync();
        this.askedAbout.clear();
    }

    public update(data: RealtimeStatusData): void {
        this.each('STATUS_SYSTEM', data.STATUS_SYSTEM, (entry) => this.updateSystem(entry as SystemTemperatureData));
        this.each('STATUS_PARTITIONS', data.STATUS_PARTITIONS, (entry) => this.updatePartition(entry));
        this.each('STATUS_CONNECTION', data.STATUS_CONNECTION, (entry) => this.updateCloud(entry));
        this.each('STATUS_PANEL', data.STATUS_PANEL, (entry) => {
            this.updateVoltage('sensor_system_supply_voltage', 'Tensione Alimentazione Centrale', entry.M);
            this.updateVoltage('sensor_system_battery_voltage', 'Tensione Batteria Centrale', entry.B);
        });
    }

    public handleRead(payload: Record<string, unknown>): void {
        this.each('PARTITIONS', payload.PARTITIONS, (entry) => {
            const name = text(entry.DES);
            if (name) this.partitionNames.set(String(entry.ID), name);
        });
        this.each('STATUS_FAULTS', payload.STATUS_FAULTS, (entry) => this.reportDetail('fault', entry));
        this.each('STATUS_TAMPERS', payload.STATUS_TAMPERS, (entry) => this.reportDetail('tamper', entry));
    }

    private each(label: string, entries: unknown, handle: (entry: Record<string, unknown>) => void): void {
        if (!Array.isArray(entries)) return;
        for (const entry of entries as unknown[]) {
            runIsolated(this.deps.log, `${label} entry ${rawItemId(entry)}`, () => handle(record(entry)));
        }
    }

    private updateSystem(system: SystemTemperatureData): void {
        for (const sensor of SYSTEM_SENSORS) {
            const reading = sensor.read(system);
            if (reading) this.publisher.publish(sensor, { value: reading.active ? 1 : 0, codes: reading.codes });
        }
        this.askWhich(system, 'FAULT', 'STATUS_FAULTS');
        this.askWhich(system, 'TAMPER', 'STATUS_TAMPERS');
    }

    private updatePartition(entry: Record<string, unknown>): void {
        const id = text(entry.ID);
        if (!id || !/^\d+$/.test(id)) return;
        const name = this.partitionNames.get(id) ?? `Partizione ${id}`;
        const arm = text(entry.ARM);
        // D disarmed; IA armed, DA armed with delay, IT entry time, OT exit time.
        if (arm && ['D', 'IA', 'DA', 'IT', 'OT'].includes(arm)) {
            this.publisher.publish(
                { id: partitionSensorId(id, 'armed'), name: `${name} Inserita`, description: 'Inserimento della partizione' },
                { value: arm === 'D' ? 0 : 1, codes: [arm] },
            );
        }
        // OK none, AL in progress, AM memory of a past alarm.
        const alarm = text(entry.AST);
        if (alarm && ['OK', 'AL', 'AM'].includes(alarm)) {
            this.publisher.publish(
                { id: partitionSensorId(id, 'alarm'), name: `${name} Allarme`, description: 'Allarme della partizione' },
                { value: alarm === 'AL' ? 1 : 0, codes: [alarm] },
            );
        }
    }

    private updateCloud(entry: Record<string, unknown>): void {
        const state = text(record(entry.CLOUD).STATE);
        if (!state || state === 'NA') return;
        this.publisher.publish(
            { id: 'sensor_system_cloud', name: 'Problema Cloud Centrale', description: 'Collegamento della centrale al cloud' },
            { value: state === 'OPERATIVE' ? 0 : 1, codes: [state] },
        );
    }

    private updateVoltage(id: PanelDetailSensorId, name: string, raw: unknown): void {
        const volts = parseFloatInRange(raw, 0, 60);
        if (volts === undefined) return;
        const known = this.deps.state.devices.get(id);
        const last = known?.type === 'sensor' ? known.status.value : undefined;
        const steady = last !== undefined && Math.abs(volts - last) < VOLTAGE_STEP - 1e-6;
        this.publisher.publish({ id, name, description: name }, { sensorType: 'voltage', unit: 'V', value: steady ? last : volts });
    }

    private askWhich(system: SystemTemperatureData, field: 'FAULT' | 'TAMPER', read: PanelDetailRead): void {
        const reading = fromList(field)(system);
        if (!reading) return;
        const codes = [...reading.codes].sort().join();
        if (codes === (this.askedAbout.get(field) ?? '')) return;
        this.askedAbout.set(field, codes);
        if (codes) this.deps.requestRead(read);
        else this.lastDetail.delete(read);
    }

    /** `{ LOST_BUS: [{ TYPE, DES, STA }] }`: an `STA` with an `M` is the memory of a past event. */
    private reportDetail(kind: 'fault' | 'tamper', entry: Record<string, unknown>): void {
        const lines: string[] = [];
        for (const [code, items] of Object.entries(entry)) {
            if (!Array.isArray(items)) continue;
            for (const item of items.map(record)) {
                if (text(item.STA)?.includes('M')) continue;
                lines.push(`${code} (${text(item.DES) ?? text(item.TYPE) ?? 'unnamed'})`);
            }
        }
        const detail = lines.slice(0, MAX_DETAILS).join(', ');
        const key = kind === 'fault' ? 'STATUS_FAULTS' : 'STATUS_TAMPERS';
        if (!detail || this.lastDetail.get(key) === detail) return;
        this.lastDetail.set(key, detail);
        this.deps.log.warn(`The panel reports a ${kind}: ${detail}`);
    }
}
