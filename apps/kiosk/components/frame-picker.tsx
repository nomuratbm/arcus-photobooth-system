"use client";

import Image from "next/image";
import Link from "next/link";
import { useEffect, useState } from "react";

const DEFAULT_CAMERA = "default";

type CameraChoice = {
  id: string;
  label: string;
};

const POSSIBLE_FRAMES = [
  {
    id: "nice",
    label: "Nice list",
    src: "/frames/default/nice.png",
    tiltClass: "-rotate-2",
  },
  {
    id: "naughty",
    label: "Naughty list",
    src: "/frames/default/naughty.png",
    tiltClass: "rotate-2",
  },
];

function preloadCameraBooth() {
  if (typeof window === "undefined") return;
  void import("@/components/kiosk-booth");
}

function videoInputs(devices: MediaDeviceInfo[]): CameraChoice[] {
  const cameras: CameraChoice[] = [];
  for (const device of devices) {
    if (device.kind !== "videoinput" || device.deviceId === "") continue;
    const label = device.label.trim();
    cameras.push({
      id: device.deviceId,
      label: label === "" ? `Camera ${cameras.length + 1}` : label,
    });
  }
  return cameras;
}

export function FramePicker() {
  const [cameraId, setCameraId] = useState(DEFAULT_CAMERA);
  const [cameras, setCameras] = useState<CameraChoice[]>([]);
  const cameraStillListed =
    cameraId === DEFAULT_CAMERA || cameras.some((camera) => camera.id === cameraId);
  const selectedCamera = cameraStillListed ? cameraId : DEFAULT_CAMERA;
  const cameraParams = new URLSearchParams();
  if (selectedCamera !== DEFAULT_CAMERA) cameraParams.set("camera", selectedCamera);
  const query = cameraParams.toString();

  useEffect(() => {
    const media = navigator.mediaDevices;
    if (!media) return;

    let cancelled = false;

    async function listCameras() {
      const devices = await media.enumerateDevices();
      if (cancelled) return;
      setCameras(videoInputs(devices));
    }

    async function loadCameras() {
      const listed = await media.enumerateDevices();
      const needsLabels = listed.some(
        (device) => device.kind === "videoinput" && device.deviceId !== "" && device.label === "",
      );
      if (needsLabels) {
        try {
          const stream = await media.getUserMedia({ audio: false, video: true });
          stream.getTracks().forEach((track) => track.stop());
        } catch {
          // Names stay generic until camera access is allowed.
        }
      }
      if (cancelled) return;
      await listCameras();
    }

    void loadCameras();
    const onDeviceChange = () => {
      void listCameras();
    };
    media.addEventListener("devicechange", onDeviceChange);

    return () => {
      cancelled = true;
      media.removeEventListener("devicechange", onDeviceChange);
    };
  }, []);

  return (
    <div className="flex w-full flex-col items-stretch gap-10">
      <div className="grid grid-cols-2 gap-6">
        {POSSIBLE_FRAMES.map((frame) => (
          <figure
            key={frame.id}
            className={`rounded-xl bg-paper p-3 pb-4 text-ink shadow-2xl ${frame.tiltClass}`}
          >
            {/* Frame art is a tall 1:3 strip, so the box is height-driven to match. */}
            <div className="relative mx-auto aspect-[1/3] h-[42dvh] max-w-full overflow-hidden rounded-md bg-ink/5">
              <Image
                src={frame.src}
                alt={`${frame.label} frame preview`}
                fill
                sizes="300px"
                className="object-contain"
              />
            </div>
            <figcaption className="font-display mt-3 text-center text-3xl">{frame.label}</figcaption>
          </figure>
        ))}
      </div>
      <label className="block w-full max-w-md space-y-2">
        <span className="text-sm tracking-wide text-paper/70 uppercase">Camera</span>
        <select
          value={selectedCamera}
          onChange={(event) => setCameraId(event.target.value)}
          className="w-full rounded-2xl border border-paper/20 bg-ink px-4 py-3 text-base text-paper outline-none focus:border-amber"
        >
          <option value={DEFAULT_CAMERA}>Default camera</option>
          {cameras.map((camera) => (
            <option key={camera.id} value={camera.id}>
              {camera.label}
            </option>
          ))}
        </select>
      </label>
      <Link
        href={query ? `/camera?${query}` : "/camera"}
        onMouseEnter={preloadCameraBooth}
        onFocus={preloadCameraBooth}
        className="btn-gold self-start"
      >
        Open camera
      </Link>
    </div>
  );
}