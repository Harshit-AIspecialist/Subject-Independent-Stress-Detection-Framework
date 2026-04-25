import assert from "node:assert/strict";
import { parseHeartRateMeasurement } from "../hooks/useBluetoothHeartRate.ts";

const bpmOnly = new DataView(Uint8Array.from([0x00, 72]).buffer);
assert.deepEqual(parseHeartRateMeasurement(bpmOnly), {
  heartRate: 72,
  rrIntervalsMs: [],
});

const rr1 = 800;
const rr2 = 1000;
const withRr = new DataView(
  Uint8Array.from([
    0x10,
    75,
    rr1 & 0xff,
    rr1 >> 8,
    rr2 & 0xff,
    rr2 >> 8,
  ]).buffer
);
assert.deepEqual(parseHeartRateMeasurement(withRr), {
  heartRate: 75,
  rrIntervalsMs: [(rr1 / 1024) * 1000, (rr2 / 1024) * 1000],
});

const bpm16BitWithEnergyAndRr = new DataView(
  Uint8Array.from([0x19, 0x2c, 0x01, 0x05, 0x00, 0x00, 0x04]).buffer
);
assert.deepEqual(parseHeartRateMeasurement(bpm16BitWithEnergyAndRr), {
  heartRate: 300,
  rrIntervalsMs: [(1024 / 1024) * 1000],
});

console.log("Bluetooth heart-rate parser tests passed");
