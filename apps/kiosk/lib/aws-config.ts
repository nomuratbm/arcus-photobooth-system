import "server-only";

/**
 * Region for the kiosk's own server-side S3 clients (print desk and the
 * /api/photo proxy). Amplify Hosting rejects environment variable names that
 * start with the reserved AWS_ prefix, so hosted deployments set
 * PHOTOBOOTH_AWS_REGION instead; AWS_REGION still works for local
 * development and any host without that restriction.
 */
export function resolveAwsRegion(): string {
  return (
    process.env.PHOTOBOOTH_AWS_REGION?.trim() ||
    process.env.AWS_REGION?.trim() ||
    ""
  );
}
