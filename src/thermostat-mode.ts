export type ThermostatMode = 'off' | 'heat' | 'cool' | 'auto';

/**
 * A Ksenia mode string as a domain mode, or `undefined` for a value the plugin
 * does not know: an unknown state must not be shown as "off".
 */
export function parseKseniaMode(mode: unknown): ThermostatMode | undefined {
    if (typeof mode !== 'string') return undefined;
    switch (mode.trim().toLowerCase()) {
        case '1':
        case 'heat':
        case 'heating':
        case 'riscaldamento':
            return 'heat';
        case '2':
        case 'cool':
        case 'cooling':
        case 'raffreddamento':
            return 'cool';
        case '3':
        case 'auto':
        case 'automatic':
        case 'automatico':
            return 'auto';
        case '0':
        case 'off':
        case 'spento':
            return 'off';
        default:
            return undefined;
    }
}

/**
 * Program modes as the panel reports them. `CFG_THERMOSTATS.ACT_MODE` carries
 * `WEEKLY`; the realtime `ACT_MODEL` carries the day of the program in use
 * (seen on a real panel). `SD1` and `SD2` are the special-day programs, `S_DAY1`
 * and `S_DAY2` their other spelling in the official app. `AUTO` was never seen
 * and is accepted for panels that may use it.
 */
const PROGRAM_MODES = new Set([
    'WEEKLY', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT', 'SUN', 'SD1', 'SD2', 'S_DAY1', 'S_DAY2', 'AUTO',
]);

/** `ACT_MODE` / `ACT_MODEL` as a domain mode, or `undefined` for a value the plugin does not know. */
export function parsePanelThermostatMode(value: string | undefined, season: string | undefined): ThermostatMode | undefined {
    const mode = value?.trim().toUpperCase() ?? '';
    if (mode === 'OFF') return 'off';
    if (PROGRAM_MODES.has(mode)) return 'auto';
    // MAN_TMR: manual for a set time.
    if (mode === 'MAN' || mode === 'MAN_TMR') return season?.trim().toUpperCase() === 'SUM' ? 'cool' : 'heat';
    return undefined;
}

export function domainModeToHomeKitTarget(mode: ThermostatMode): 0 | 1 | 2 | 3 {
    switch (mode) {
        case 'heat':
            return 1;
        case 'cool':
            return 2;
        case 'auto':
            return 3;
        default:
            return 0;
    }
}

export function homeKitTargetToDomainMode(value: number): ThermostatMode {
    switch (value) {
        case 1:
            return 'heat';
        case 2:
            return 'cool';
        case 3:
            return 'auto';
        default:
            return 'off';
    }
}

/**
 * HomeKit CurrentHeatingCoolingState (0 idle, 1 heating, 2 cooling). The
 * panel's output state decides when known; heat or cool comes from the mode
 * and, in AUTO, from the season (`WIN` heats, `SUM` cools). Without the output
 * state the room and target temperatures stand in, in the season's direction.
 */
export function deriveHomeKitCurrentState(
    mode: ThermostatMode,
    currentTemperature: number,
    targetTemperature: number,
    outputActive?: boolean,
    season?: 'WIN' | 'SUM',
): 0 | 1 | 2 {
    if (mode === 'off' || outputActive === false) {
        return 0;
    }
    const direction = mode === 'heat' ? 1 : mode === 'cool' ? 2 : seasonDirection(season);
    if (outputActive === true && direction !== undefined) {
        return direction;
    }
    if (direction === 1) return currentTemperature < targetTemperature ? 1 : 0;
    if (direction === 2) return currentTemperature > targetTemperature ? 2 : 0;
    if (currentTemperature < targetTemperature) return 1;
    if (currentTemperature > targetTemperature) return 2;

    return 0;
}

function seasonDirection(season: 'WIN' | 'SUM' | undefined): 1 | 2 | undefined {
    if (season === 'WIN') return 1;
    if (season === 'SUM') return 2;
    return undefined;
}
