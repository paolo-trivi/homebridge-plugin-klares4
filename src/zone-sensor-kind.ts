import type { ZoneSensorKind } from './types';

/**
 * The sensor a zone is shown as, from the category the panel gives it
 * (`ZONES[].CAT`). Everything else, buttons and panic zones included, stays a
 * contact: open means the zone is triggered.
 */
const KIND_BY_CATEGORY: Readonly<Record<string, ZoneSensorKind>> = {
    IMOV: 'motion',
    EMOV: 'motion',
    SMOKE: 'smoke',
    FIRE: 'smoke',
    FLOOD: 'leak',
};

export function zoneSensorKind(category: string | undefined, enabled: boolean): ZoneSensorKind {
    return (enabled && category && KIND_BY_CATEGORY[category]) || 'contact';
}
