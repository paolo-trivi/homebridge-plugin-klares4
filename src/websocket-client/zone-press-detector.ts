import type { KseniaZone, KseniaZoneStatusRaw } from '../types';
import { setBounded } from './bounded-map';

/** Panel category of a command zone, for example a wall button wired to an input. */
const COMMAND_ZONE_CATEGORY = 'CMD';

/** How long a press the panel no longer shows is held open, so that every controller sees it. */
export const PRESS_HOLD_MS = 1200;

/**
 * Finds the presses of a command zone that began and ended between two panel
 * updates. The panel sends a zone only when something happened to it, about
 * once per second, with the state it has at that moment: a short press arrives
 * as `STA: "R"` for a zone that was already at rest.
 *
 * Such an entry counts as a press only when nothing else explains it: any other
 * field that differs from the previous entry (a bypass, a memory that was
 * cleared, a new label) is the reason the panel sent it.
 */
export class ZonePressDetector {
    private readonly lastFields = new Map<string, Map<string, string>>();
    private readonly holds = new Map<string, NodeJS.Timeout>();

    /**
     * Records the entry and tells whether it is a missed press.
     * @param wasOpen the zone state before this entry
     * @param live    a change sent by the panel, not the answer to a read or to the registration
     */
    public isMissedPress(zone: KseniaZone, raw: KseniaZoneStatusRaw, wasOpen: boolean, live: boolean): boolean {
        const known = this.lastFields.get(zone.id);
        const fields = known ?? new Map<string, string>();
        let otherChange = false;
        for (const [key, value] of Object.entries(raw)) {
            if (key === 'STA') continue;
            const text = JSON.stringify(value) ?? '';
            if (fields.get(key) !== text) otherChange = true;
            fields.set(key, text);
        }
        if (!known) setBounded(this.lastFields, zone.id, fields);
        if (!live || !known || otherChange || zone.category !== COMMAND_ZONE_CATEGORY) return false;
        return typeof raw.STA === 'string' && raw.STA.trim().toUpperCase() === 'R'
            && (!wasOpen || this.holds.has(zone.id));
    }

    /** Runs `release` after the hold time; a new press of the same zone starts the time again. */
    public hold(zoneId: string, release: () => void): void {
        this.cancelHold(zoneId);
        const timer = setTimeout(() => {
            this.holds.delete(zoneId);
            release();
        }, PRESS_HOLD_MS);
        timer.unref?.();
        this.holds.set(zoneId, timer);
    }

    /** The panel has spoken again about this zone: its own state wins over a pending release. */
    public cancelHold(zoneId: string): void {
        clearTimeout(this.holds.get(zoneId));
        this.holds.delete(zoneId);
    }
}
