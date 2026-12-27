import type { Logger } from 'homebridge';
import type { KseniaZoneStatusRaw, ZoneStatus } from '../types';

type ZonePatch = Partial<ZoneStatus>;

const KNOWN_VALUES: Readonly<Record<string, readonly string[]>> = {
    STA: ['A', 'R', 'T', 'FM', 'E'],
    BYP: ['NO', 'MAN_M', 'MAN_I'],
    A: ['N', 'M', 'C'],
    FM: ['F', 'T'],
    T: ['N', 'M', 'C'],
};

/**
 * What one STATUS_ZONES field says about the zone. The meaning comes from the
 * panel's own web UI and from the official app; `STA` R/A, `BYP` and the
 * resting values were also seen in real captures.
 * - `STA` is the state now: `R` at rest, `A` open or in alarm, `T` tampered,
 *   `FM` and `E` in fault. A tampered or faulty zone does not say whether it is
 *   open, so `open` keeps its last value.
 * - `A`, `T` and `FM` are the *memory* of a past alarm, tamper and fault, kept
 *   until it is cleared on the panel: never the current state. `C` is a cycle
 *   that `STA` describes while it lasts, and a memory once the zone is at rest.
 * - `BYP`: anything but `NO` is a bypass (`MAN_M` by hand, `MAN_I` at arming),
 *   so that an unknown code never hides a bypassed zone.
 * `undefined`: the value is not interpreted and changes nothing.
 */
function readField(field: string, value: string, sta: string | undefined): ZonePatch | undefined {
    switch (field) {
        case 'STA':
            switch (value) {
                case 'R': return { open: false, tampered: false, fault: false };
                case 'A': return { open: true, tampered: false, fault: false };
                case 'T': return { tampered: true, fault: false };
                case 'FM':
                case 'E': return { tampered: false, fault: true };
                default: return undefined;
            }
        case 'BYP': return { bypassed: value !== 'NO' };
        case 'A': return memory('alarmMemory', value, sta);
        case 'T': return memory('tamperMemory', value, sta);
        case 'FM': return value === 'T' ? { faultMemory: true } : value === 'F' ? { faultMemory: false } : undefined;
        default: return undefined;
    }
}

function memory(flag: 'alarmMemory' | 'tamperMemory', value: string, sta: string | undefined): ZonePatch | undefined {
    if (value === 'N') return { [flag]: false };
    if (value === 'M') return { [flag]: true };
    if (value === 'C' && sta !== undefined) return { [flag]: sta === 'R' };
    return undefined;
}

export class ZoneFieldReader {
    /** `field=value` pairs the plugin does not know, logged once each. */
    private readonly reportedValues = new Set<string>();

    constructor(private readonly log: Logger) {}

    /** Applies the fields present in `raw`; true when at least one was read. */
    public apply(status: ZoneStatus, raw: KseniaZoneStatusRaw): boolean {
        let read = false;
        const sta = fieldValue(raw.STA);
        for (const field of ['STA', 'BYP', 'A', 'FM', 'T'] as const) {
            const value = fieldValue(raw[field]);
            if (value === undefined) continue;
            this.reportUnknown(field, value);
            const patch = readField(field, value, sta);
            if (!patch) continue;
            Object.assign(status, patch);
            read = true;
        }
        return read;
    }

    private reportUnknown(field: string, value: string): void {
        const key = `${field}=${value}`;
        if (KNOWN_VALUES[field]?.includes(value) || this.reportedValues.has(key)) return;
        this.reportedValues.add(key);
        this.log.info(
            `Zone status field ${field} reported "${value}", a value the plugin does not know; `
            + 'please report it with a debug capture so its meaning can be confirmed.',
        );
    }
}

function fieldValue(raw: unknown): string | undefined {
    if (typeof raw !== 'string') return undefined;
    const value = raw.trim().toUpperCase();
    return value === '' ? undefined : value;
}
