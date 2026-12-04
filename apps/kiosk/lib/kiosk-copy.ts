export type KioskErrorCode =
  | "NO_FACE"
  | "INVALID_ANALYSIS"
  | "ASSET_MISSING"
  | "INTERNAL";

export type LiveHintCode =
  | "noFace"
  | "tooFar"
  | "turnedFace"
  | "multipleFaces";

export const KIOSK_COPY = {
  welcome: {
    title: "Naughty or Nice Photobooth",
    subtitle: "Step up, smile for the camera, and get your holiday keepsake photo.",
    cta: "Start",
  },

  privacyNotice: {
    heading: "Before we take your photo",
    summary:
      "Face detection runs on this kiosk so you can preview your Santa hat live. When you take a photo, the captured image and basic facial landmark points are sent to our processing service to add your hat and holiday frame.",
    entertainmentNote:
      "This booth is just for fun. Your result is based only on smile width—it does not identify you or judge your mood or personality.",
    // Open team decision (Ryan / team): replace the retention placeholder below once
    // the S3 lifecycle policy for raw/ and final/ is finalized. Do not substitute the
    // 1-hour DynamoDB session TTL for photo retention.
    retentionNote:
      "Original camera photos (raw/) expire automatically after [TBD: agreed raw retention period]. Finished framed photos (final/) are kept for event printing according to [TBD: agreed final photo retention policy].",
    confirmAction: "Continue",
  },

  verdicts: {
    nice: {
      badge: "Nice",
      banner: "You're on the Nice List!",
    },
    naughty: {
      badge: "Naughty",
      banner: "A little holiday mischief!",
    },
    disclaimer:
      "Just for fun! Your result is based on smile width, not your personality.",
  },

  retake: {
    prompt: "Want another shot? Try again!",
    action: "Take another photo",
  },

  liveHints: {
    noFace: "Face the camera to get started.",
    tooFar: "Move a little closer.",
    turnedFace: "Look straight at the camera.",
    multipleFaces: "Make sure everyone is in the frame.",
  } satisfies Record<LiveHintCode, string>,

  status: {
    connecting: "Getting the booth ready…",
    uploading: "Sending your photo…",
    processing: "Adding your Santa hat and holiday frame…",
    done: "Your holiday photo is ready!",
    reconnecting: "Reconnecting to the booth…",
    cameraUnavailable:
      "We can't access the camera right now. Please check camera permissions or ask event staff for help.",
  },

  errors: {
    NO_FACE:
      "We couldn't find a face in that photo. Face the camera and try again!",
    INVALID_ANALYSIS:
      "Something got out of sync with that capture. Let's try again!",
    ASSET_MISSING:
      "Holiday frame assets are temporarily unavailable. Please try again or ask event staff for help.",
    INTERNAL:
      "Something went wrong while creating your photo. Please try again!",
  } satisfies Record<KioskErrorCode, string>,

  errorFallbackAction: "Try again",
} as const;

export function getFriendlyErrorMessage(code: string | undefined): string {
  if (
    code === "NO_FACE" ||
    code === "INVALID_ANALYSIS" ||
    code === "ASSET_MISSING" ||
    code === "INTERNAL"
  ) {
    return KIOSK_COPY.errors[code];
  }
  return KIOSK_COPY.errors.INTERNAL;
}
