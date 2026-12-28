# WebSocket Protocol

## Transport and Session

- Connection target:
  - HTTPS WSS: `wss://<ip>:443/KseniaWsock/`
  - HTTP WS: `ws://<ip>:80/KseniaWsock/`
  - An IPv6 address is put in brackets in the URL.
- WebSocket subprotocol: `KS_WSOCK`.
- TLS: the panel uses a self-signed certificate and old TLS settings. With `allowInsecureTls: true` (and `https`) the plugin skips certificate verification and allows the legacy renegotiation flags; without it the connection is strict. Both failures are recognized in the log with a hint naming `allowInsecureTls`.
- Frames larger than 4 MiB (real frames are a few tens of kB) close the connection, which is then re-established.
- Heartbeat: a native WebSocket ping every `heartbeatInterval`. No pong for two intervals means a half-open connection: the plugin reports "disconnected" at once, pending commands fail immediately and the session reconnects.

## Envelope and CRC

Every frame, in both directions, is a JSON object:

| Field | Meaning |
|---|---|
| `SENDER`, `RECEIVER` | Sender label (the `sender` option); the panel answers with its own identifier |
| `CMD` | Command family: `LOGIN`, `READ`, `REALTIME`, `CMD_USR`, `WRITE_CFG` and their `*_RES` answers, `NOT_MASK_UNSOLICITED` |
| `ID` | Request identifier, echoed by the answer (some firmwares echo it as a JSON number) |
| `PAYLOAD_TYPE` | What the command is about (`ZONES`, `MULTI_TYPES`, `CFG_THERMOSTATS`, `CMD_SET_OUTPUT`, ...) |
| `PAYLOAD` | An object. `ID_LOGIN` (the session) and `PIN` are filled in by the plugin |
| `TIMESTAMP` | Unix seconds, as text |
| `CRC_16` | CRC-16 of the frame (polynomial 0x1021, seed 0xFFFF, as in `websocket-client/crc16.ts`) over the UTF-8 bytes up to and including the `"CRC_16"` key, written as `0x` and four hex digits. The plugin's algorithm matched every inbound frame of the real captures it was checked against |

**Inbound frames are checked before anything reads them.** A frame is dropped and logged (never quoted, since it may carry names of the site) when it is not valid JSON, is not an object, has no `CMD`, has a `PAYLOAD` that is not an object, or is plain ASCII and carries a `CRC_16` that does not match (certain corruption). A frame with non-ASCII text (an accented name, for example) whose `CRC_16` differs is accepted and reported once, with a request to open an issue: how the panel encodes those characters for the CRC has not been verified on a real panel yet. A frame with no `CRC_16` is accepted. The log counts the dropped frames of the session.

`RESULT` in answers is read the same way everywhere (case and spaces ignored, so `ok` is accepted); a `RESULT` that is not text is a refusal.

## Login and the Login Guard

- Login command: `CMD=LOGIN`, `PAYLOAD_TYPE=UNKNOWN`, with `PIN`. On an accepted `LOGIN_RES` the plugin stores `ID_LOGIN` and starts the synchronization. The `LOGIN` frame is logged only at debug level, masked, and never at every reconnection at normal level.
- **What counts as a refused login:** an explicit refusal by the panel, with or without the ID of the request. Only refusals count towards the guard.
- **After 3 refused logins in a row** the plugin does not stop for good: it slows down to **one attempt per hour**, logs at every refused attempt what to check (the PIN, and that the user is enabled on the panel), and resets on the first accepted login. Restarting Homebridge reconnects at once. The slowdown protects against panels that lock a user out after wrong codes.
- **A login without a usable answer** (no answer before the login timeout, the panel closing the socket first, an accepted answer without a session ID, a network error) says nothing about the PIN: it stays in the normal reconnection backoff, at most 60 seconds between attempts. After 5 of them in a row one warning names the likely causes (the panel is restarting, busy, or at its limit of open sessions).

## Synchronization

Each login is one synchronization. The plugin sends, in order:

1. `READ/ZONES`
2. `READ/MULTI_TYPES` (`OUTPUTS`, `BUS_HAS`, `SCENARIOS`)
3. `READ/STATUS_OUTPUTS`
4. `READ/STATUS_BUS_HA_SENSORS`
5. `READ/STATUS_SYSTEM`
6. `READ/PRG_THERMOSTATS`
7. `READ/CFG_THERMOSTATS`
8. `REALTIME/REGISTER` for `STATUS_ZONES`, `STATUS_OUTPUTS`, `STATUS_BUS_HA_SENSORS`, `STATUS_SYSTEM`, `STATUS_TEMPERATURES` and `SCENARIOS`

The synchronization is **complete only when the panel accepted the realtime registration**.

- A refused `ZONES` or `MULTI_TYPES` read, or a refused realtime registration, fails the synchronization: the refusal is logged as a warning, the session is closed and the plugin reconnects with backoff.
- If the panel refuses the same discovery read (`ZONES` or `MULTI_TYPES`) in 3 synchronizations in a row, the synchronization completes without it (degraded): the other devices work, the devices of the refused read are neither discovered nor removed, and a warning names the read. A refused realtime registration always reconnects: without it no status change would ever arrive.
- A refused status read or thermostat read is logged and the synchronization continues: the realtime registration carries the initial status again. The `CMD_NOT_AVAILABLE` answer to `PRG_THERMOSTATS` that panels give at every login is expected and not reported.
- A panel that never answers the realtime registration is reconnected after 60 seconds.
- A device that a complete discovery section no longer lists is dropped from the client's live state (so a deleted or re-categorised device cannot keep receiving the status of its successor). A read in which one element could not be processed drops nothing. The platform removes accessories only after three complete synchronizations.
- Statuses received for devices that were never discovered are kept for at most 512 IDs.

## Reconnection

Exponential backoff from `reconnectInterval`, with a ceiling of 60 seconds and about 10 % jitter, one timer at a time. The backoff restarts only after a **complete synchronization**, not after a bare login: a panel that accepts the login but refuses the data reads is retried with a growing delay. After the login guard has slowed reconnection, the delay is one hour.

## Routing

- Responses (`*_RES`) go through the protocol router; `READ_RES` payloads update discovery state and caches.
- `REALTIME_RES/REGISTER_ACK` and realtime changes both update the runtime state.
- `NOT_MASK_UNSOLICITED` with `NM_CHANGES` tells the plugin that the configuration of a thermostat changed on the panel; the cached configuration is dropped and re-read before it is used again.
- One malformed entry in a frame, or an error while handling one device, is logged with the frame type, the device ID and a stack trace and does not drop the other devices of the frame.

## Commands

| Command | Used for |
|---|---|
| `CMD_USR` / `CMD_SET_OUTPUT` | Lights, dimmers, covers, gates |
| `CMD_USR` / `CMD_EXE_SCENARIO` | Scenarios |
| `WRITE_CFG` / `CFG_ALL` with `CFG_THERMOSTATS` | Thermostats (answer `WRITE_CFG_RES`) |

The legacy thermostat fallback `WRITE/THERMOSTAT` is not used. Commands only reach outputs and scenarios the plugin discovered with that kind: a command for anything else (a stale cached accessory of a hidden output, an MQTT topic) is refused and nothing is sent. Before the first synchronization has listed the devices, commands from cached accessories are refused too.

### Lifecycle of a command

`requested` → `queued` → `sent` → `acknowledged` (the answer carries `RESULT=OK`) or `state-confirmed` (the output really changed) → or `rejected` / `timed out`. A socket write alone is never a success.

- **Queue.** Commands are queued per device. The deadline is `commandTimeoutMs`: a command still queued after it is refused, never sent late. At most 4 commands wait behind the running one for a device.
- **Per-device policies.** Lights, dimmers and covers: `latest-wins` (only the newest waiting command is kept, the others are refused). Gates and scenarios: `reject-while-busy` (pressing again while a pulse waits for the panel is refused). Thermostat writes: serial, one running and one waiting per panel thermostat (commands for the same thermostat are merged before queueing).
- **Correlation.** The answer is matched by `ID`; numeric IDs are matched too. Only when the panel gives no usable ID and exactly one pending command is compatible is that one used (`single-compatible`). A response ID that was already settled is not reused.
- **Acknowledgement.** For every command that changes something on the panel (`CMD_USR`, `WRITE_CFG`) only an explicit `RESULT=OK` acknowledges it; an answer without it is a failure, and a command sent without any confirmation is an error, never a success.
- **State confirmation.** Output writes (lights, dimmers, covers) are confirmed by the realtime state only as a **transition observed after the command was registered**: the output must actually change to the requested state. A state the output already had, or the late event of an earlier command on the same output (for up to one command timeout), does not count; numbers are compared strictly; a refusal from the panel always wins.
- **Validation.** `NaN`, `Infinity`, a non-number brightness or position and an on/off that is not a boolean are refused before anything is sent.
- When the connection drops, every pending and queued command is refused.

## Thermostat-Relevant Payloads

### `CFG_THERMOSTATS`

Persistent thermostat configuration. It is read at login, re-read before a setpoint write, and used for the partial write forms described in [Domus Thermostats and KSA](./domus-thermostats.md). Its `PRG_CHECK` counter is the baseline for change detection.

### `STATUS_TEMPERATURES`

Realtime thermostat status: current temperature, target (when a valid number), HVAC mode, season (`ACT_SEA`) and output state. **Its `ID` is the DOMUS sensor ID**, not the thermostat configuration ID.

### `STATUS_OUTPUTS`

Output runtime status; for thermostats it is secondary (activity correlation), not a routing authority. For lights and covers it is the realtime source of the state confirmation.

### `PRG_THERMOSTATS`

Structural map, if the firmware exposes it: thermostat program ID, linked DOMUS sensor (`PERIPH.PID`) and the heating and cooling outputs (their role). Used to resolve command routing without guessing.

### Zone fields

`BYP` other than `NO` means bypassed; `STA` is the state now: `R` closed, `A` open, `T` tampered (HomeKit `StatusTampered`), `FM` or `E` in fault (`StatusFault`); a tampered or faulty zone keeps its last open state. `A`, `T` and `FM` are the memories of a past alarm, tamper and fault (`N`/`F` none, `M`/`T` memory, `C` cycle), kept until they are cleared on the panel. Only `R`, `A` and the bypass codes were seen on a real panel; the others come from the code of the panel's web UI and of the official app. A field that is missing from an update leaves that field of the zone unchanged. A value the plugin does not know is logged once.

The panel sends the zones that changed about once per second, with the state they have at that moment. A press of a wall button shorter than that arrives as `R` on a zone already at rest. On command zones (`CAT` `CMD`) the plugin reads such an entry, when no other field changed, as a press: the zone opens for 1.2 seconds. Two presses within that time show as one.

### Panel status (`STATUS_SYSTEM`)

Besides `TEMP`, an entry carries `ARM` (`S` is the state code: `D` disarmed, `P` partially armed, `T` fully armed, with `_IN` or `_OUT` while a delay runs; `D` is the free-text mode name), the active lists `ALARM`, `TAMPER` and `FAULT`, and their latched memories `ALARM_MEM`, `TAMPER_MEM` and `FAULT_MEM`. A realtime update carries only the fields that changed. With `exposePanelStatus` the plugin reads `ARM.S` and the active lists; a missing or unreadable field leaves the sensor unchanged, the mode name is not used. The memories are read only with `exposePanelDetails`. Not observed on a real panel yet: non-empty active lists.

### Panel details (`exposePanelDetails`)

- `READ` of `PARTITIONS` before the registration, for the names (`DES`). A refusal is not reported.
- `STATUS_PARTITIONS`, `STATUS_CONNECTION`, `STATUS_PANEL` and `STATUS_UPDATE` are added to the realtime registration. If the panel refuses it, the plugin registers again in the same session, first without `STATUS_UPDATE`, then without any of them.
- `STATUS_PARTITIONS`: `ARM` is `D` disarmed, `IA` armed, `DA` armed with delay, `IT` entry time, `OT` exit time; `AST` is `OK`, `AL` alarm in progress, `AM` memory.
- `STATUS_CONNECTION`: `CLOUD.STATE` (`OPERATIVE`), `INET` (`ETH`: the route to the Internet in use) and `ETH.LINK` (`OK`) are used; any other value is a problem. The frame also carries network and mobile identifiers, masked in the debug file.
- `STATUS_PANEL`: `M` supply and `B` battery voltage. It arrives every few seconds and can be partial.
- `STATUS_UPDATE`: `AVAILABLE_VERS.PANEL` is the firmware the panel offers, compared with `VER_LITE.FW` of `LOGIN_RES`.
- `STATUS_ZONES`: `BYP` other than `NO` is a bypassed zone.
- `STATUS_FAULTS` and `STATUS_TAMPERS` give no data in realtime: they are read when `STATUS_SYSTEM` reports a new fault or tamper. Each code lists its items (`TYPE`, `DES`, `STA`; an `STA` with an `M` is a memory).

### Sensor values

A value the panel reports as missing or unreadable (`NA`, empty, not a number), or outside the plausible range (999 °C, 150 % humidity, a cover position of `abc`), is discarded: the device stays "not yet observed" (HomeKit "No Response") until a valid reading arrives.
