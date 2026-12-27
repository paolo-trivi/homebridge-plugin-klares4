export interface LightStatus {
    on: boolean;
    brightness?: number;
    dimmable: boolean;
}

export interface CoverStatus {
    position: number;
    targetPosition?: number;
    state: 'stopped' | 'opening' | 'closing';
}

/**
 * What the output does inside its thermostat program: it is the program's
 * `HEATING_OUT`, its `COOLING_OUT`, or both.
 */
export type ThermostatOutputRole = 'heating' | 'cooling' | 'heating-cooling';

export interface ThermostatStatus {
    currentTemperature: number;
    targetTemperature: number;
    mode: 'off' | 'heat' | 'cool' | 'auto';
    humidity?: number;
    hvacOutputActive?: boolean;
    /** Active season: realtime `ACT_SEA`, else the cfg read from the panel. */
    season?: 'WIN' | 'SUM';
    /** Role of this output in its thermostat program (`HEATING_OUT` / `COOLING_OUT`), when known. */
    outputRole?: ThermostatOutputRole;
    /**
     * `true` while the thermostat programs have not been read yet in this
     * session and no `.ksa` backup provided them: `outputRole` then comes from
     * the output's name and may still change.
     */
    outputRolePending?: boolean;
    /** When the panel last reported this thermostat in realtime (STATUS_TEMPERATURES), epoch ms. */
    observedAt?: number;
    /**
     * Event sequence number of that report: comparable with `acknowledged.seq`
     * (same client, total order, no ties). Use it, not the timestamps, to tell
     * which of the two is newer.
     */
    observedSeq?: number;
    /**
     * What the panel last acknowledged (WRITE_CFG_RES OK) for this thermostat's
     * cfg, epoch ms. Newer than `observedAt`: the realtime has not caught up yet.
     */
    acknowledged?: {
        mode?: 'off' | 'heat' | 'cool' | 'auto';
        targetTemperature?: number;
        at: number;
        /** Event sequence number of the ACK (see `observedSeq`). */
        seq?: number;
    };
}

export interface SensorStatus {
    sensorType: 'temperature' | 'humidity' | 'light' | 'motion' | 'contact' | 'voltage';
    value: number;
    unit?: string;
    /** Raw panel codes behind `value` (panel status sensors only), for example `['PS_MISS']`. */
    codes?: string[];
}

export interface ZoneStatus {
    armed: boolean;
    bypassed: boolean;
    fault: boolean;
    open: boolean;
    /** Tampered now (`STA: T`); absent until the panel reports a state. */
    tampered?: boolean;
    /** Memories of past events, kept by the panel until they are cleared there; absent until reported. */
    alarmMemory?: boolean;
    tamperMemory?: boolean;
    faultMemory?: boolean;
}

export interface ScenarioStatus {
    active: boolean;
}

export interface GateStatus {
    on: boolean;
}
