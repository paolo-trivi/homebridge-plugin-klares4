import type { KseniaDevice, KseniaSensor } from '../types';
import type { WebSocketClientState } from './types';

export interface PanelSensorPublisherDeps {
    state: WebSocketClientState;
    emitDeviceDiscovered: (device: KseniaDevice) => void;
    emitDeviceStatusUpdate: (device: KseniaDevice) => void;
}

export interface PanelSensorInfo {
    id: string;
    name: string;
    description: string;
}

export interface PanelSensorReading {
    value: number;
    /** `contact` unless given: 1 (open) means the condition is on. */
    sensorType?: 'contact' | 'voltage';
    unit?: string;
    /** Raw panel codes behind the value. */
    codes?: string[];
}

function sameCodes(a: readonly string[] | undefined, b: readonly string[] | undefined): boolean {
    if (!a || !b) return a === b;
    return a.length === b.length && a.every((code) => b.includes(code));
}

/**
 * Creates the panel's own sensors at their first reading and emits an update
 * only when something changed, or at the first reading after a login.
 */
export class PanelSensorPublisher {
    /** Sensors reported since the current sync started. */
    private readonly reportedThisSync = new Set<string>();

    constructor(private readonly deps: PanelSensorPublisherDeps) {}

    /** A new sync (login) starts: every sensor is announced again at its first reading, changed or not. */
    public startSync(): void {
        this.reportedThisSync.clear();
    }

    public publish(info: PanelSensorInfo, reading: PanelSensorReading): void {
        const { devices } = this.deps.state;
        const { value, codes } = reading;
        const known = devices.get(info.id);
        let device: KseniaSensor;
        let changed = true;
        if (known?.type === 'sensor') {
            device = known;
            changed = device.status.value !== value || !sameCodes(device.status.codes, codes);
            device.name = info.name;
            if (changed) {
                device.status.value = value;
                device.status.codes = codes;
            }
        } else {
            device = {
                id: info.id,
                type: 'sensor',
                name: info.name,
                description: info.description,
                status: { sensorType: reading.sensorType ?? 'contact', value, unit: reading.unit ?? '', ...(codes ? { codes } : {}) },
            };
            devices.set(info.id, device);
        }
        const firstOfSync = !this.reportedThisSync.has(info.id);
        this.reportedThisSync.add(info.id);
        if (firstOfSync) this.deps.emitDeviceDiscovered(device);
        if (firstOfSync || changed) this.deps.emitDeviceStatusUpdate(device);
    }
}
