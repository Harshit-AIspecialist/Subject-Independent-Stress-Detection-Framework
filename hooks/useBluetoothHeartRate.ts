"use client";

import { useCallback, useEffect, useRef, useState } from "react";

type BluetoothStatus =
  | "idle"
  | "unsupported"
  | "connecting"
  | "connected"
  | "error";

interface BluetoothDeviceLike extends EventTarget {
  name?: string;
  gatt?: {
    connect: () => Promise<BluetoothRemoteGATTServerLike>;
    connected?: boolean;
    disconnect: () => void;
  };
}

interface BluetoothRemoteGATTServerLike {
  getPrimaryService: (service: string) => Promise<BluetoothRemoteGATTServiceLike>;
}

interface BluetoothRemoteGATTServiceLike {
  getCharacteristic: (
    characteristic: string
  ) => Promise<BluetoothRemoteGATTCharacteristicLike>;
}

interface BluetoothRemoteGATTCharacteristicLike extends EventTarget {
  value?: DataView;
  startNotifications: () => Promise<BluetoothRemoteGATTCharacteristicLike>;
  stopNotifications?: () => Promise<BluetoothRemoteGATTCharacteristicLike>;
}

interface NavigatorWithBluetooth extends Navigator {
  bluetooth?: {
    requestDevice: (options: {
      filters: Array<{ services: string[] }>;
      optionalServices?: string[];
    }) => Promise<BluetoothDeviceLike>;
  };
}

export interface BluetoothHrvReading {
  heartRate: number;
  /** RMSSD in milliseconds. Null means the sensor is not sending RR intervals. */
  rmssd: number | null;
  /** Standard BLE heart-rate monitors do not usually expose LF/HF; use neutral 1. */
  lf_hf: number;
  hrv_stress_score: number | null;
  rrIntervalCount: number;
  measuredAt: string;
}

export interface BluetoothHeartRateState {
  isSupported: boolean;
  status: BluetoothStatus;
  deviceName: string | null;
  reading: BluetoothHrvReading | null;
  errorMessage: string | null;
  connect: () => Promise<void>;
  disconnect: () => void;
}

function clamp(v: number, lo = 0, hi = 1) {
  return Math.max(lo, Math.min(hi, v));
}

function computeRMSSD(rrMs: number[]): number | null {
  if (rrMs.length < 2) return null;
  let sq = 0;
  for (let i = 1; i < rrMs.length; i++) sq += (rrMs[i] - rrMs[i - 1]) ** 2;
  return Math.sqrt(sq / (rrMs.length - 1));
}

export function parseHeartRateMeasurement(value: DataView) {
  const flags = value.getUint8(0);
  const isHeartRate16Bit = Boolean(flags & 0x01);
  const hasEnergyExpended = Boolean(flags & 0x08);
  const hasRrIntervals = Boolean(flags & 0x10);

  let offset = 1;
  const heartRate = isHeartRate16Bit
    ? value.getUint16(offset, true)
    : value.getUint8(offset);
  offset += isHeartRate16Bit ? 2 : 1;

  if (hasEnergyExpended) offset += 2;

  const rrIntervalsMs: number[] = [];
  if (hasRrIntervals) {
    while (offset + 1 < value.byteLength) {
      const rr1024 = value.getUint16(offset, true);
      rrIntervalsMs.push((rr1024 / 1024) * 1000);
      offset += 2;
    }
  }

  return { heartRate, rrIntervalsMs };
}

export function useBluetoothHeartRate(): BluetoothHeartRateState {
  const [isSupported, setIsSupported] = useState(false);
  const [status, setStatus] = useState<BluetoothStatus>("idle");
  const [deviceName, setDeviceName] = useState<string | null>(null);
  const [reading, setReading] = useState<BluetoothHrvReading | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const deviceRef = useRef<BluetoothDeviceLike | null>(null);
  const characteristicRef = useRef<BluetoothRemoteGATTCharacteristicLike | null>(null);
  const rrIntervalsRef = useRef<number[]>([]);

  const handleMeasurement = useCallback((event: Event) => {
    const characteristic = event.target as BluetoothRemoteGATTCharacteristicLike;
    if (!characteristic.value) return;

    const { heartRate, rrIntervalsMs } = parseHeartRateMeasurement(
      characteristic.value
    );

    if (rrIntervalsMs.length > 0) {
      rrIntervalsRef.current.push(...rrIntervalsMs);
      rrIntervalsRef.current = rrIntervalsRef.current.slice(-60);
    }

    const rmssd = computeRMSSD(rrIntervalsRef.current);
    setReading({
      heartRate,
      rmssd,
      lf_hf: 1,
      hrv_stress_score: rmssd == null ? null : clamp((40 - rmssd) / 40),
      rrIntervalCount: rrIntervalsRef.current.length,
      measuredAt: new Date().toISOString(),
    });
  }, []);

  const handleDisconnected = useCallback(() => {
    characteristicRef.current?.removeEventListener(
      "characteristicvaluechanged",
      handleMeasurement
    );
    characteristicRef.current = null;
    deviceRef.current = null;
    setStatus("idle");
  }, [handleMeasurement]);

  useEffect(() => {
    const supported =
      typeof navigator !== "undefined" &&
      Boolean((navigator as NavigatorWithBluetooth).bluetooth);
    setIsSupported(supported);
    setStatus(supported ? "idle" : "unsupported");
  }, []);

  const disconnect = useCallback(() => {
    characteristicRef.current?.removeEventListener(
      "characteristicvaluechanged",
      handleMeasurement
    );
    void characteristicRef.current?.stopNotifications?.().catch(() => {});
    characteristicRef.current = null;

    if (deviceRef.current?.gatt?.connected) {
      deviceRef.current.gatt.disconnect();
    } else {
      setStatus("idle");
    }
    deviceRef.current = null;
  }, [handleMeasurement]);

  const connect = useCallback(async () => {
    const bluetooth = (navigator as NavigatorWithBluetooth).bluetooth;
    if (!bluetooth) {
      setStatus("unsupported");
      setErrorMessage("Web Bluetooth is not supported in this browser.");
      return;
    }

    setStatus("connecting");
    setErrorMessage(null);

    try {
      const device = await bluetooth.requestDevice({
        filters: [{ services: ["heart_rate"] }],
        optionalServices: ["battery_service"],
      });
      deviceRef.current = device;
      setDeviceName(device.name ?? "Heart rate sensor");
      device.addEventListener("gattserverdisconnected", handleDisconnected);

      const server = await device.gatt?.connect();
      if (!server) throw new Error("Could not connect to the sensor.");

      const service = await server.getPrimaryService("heart_rate");
      const characteristic = await service.getCharacteristic(
        "heart_rate_measurement"
      );
      characteristicRef.current = characteristic;
      characteristic.addEventListener(
        "characteristicvaluechanged",
        handleMeasurement
      );
      await characteristic.startNotifications();

      rrIntervalsRef.current = [];
      setReading(null);
      setStatus("connected");
    } catch (err) {
      const message =
        err instanceof Error ? err.message : "Failed to connect to sensor.";
      setErrorMessage(message);
      setStatus("error");
    }
  }, [handleDisconnected, handleMeasurement]);

  useEffect(() => disconnect, [disconnect]);

  return {
    isSupported,
    status,
    deviceName,
    reading,
    errorMessage,
    connect,
    disconnect,
  };
}
