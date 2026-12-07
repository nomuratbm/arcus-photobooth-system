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

/**
 * Optional static credentials for the kiosk's own server-side S3 clients
 * (print desk and the /api/photo proxy). Amplify Hosting SSR runtimes have
 * no IAM identity for the photo bucket and reserve the AWS_ prefix for
 * environment variables, so hosted deployments set
 * PHOTOBOOTH_AWS_ACCESS_KEY_ID / PHOTOBOOTH_AWS_SECRET_ACCESS_KEY pointing
 * at a read-only bucket user. When unset the SDK default credential chain
 * applies unchanged (local development uses the machine profile).
 */
export function resolveAwsCredentials():
  | { accessKeyId: string; secretAccessKey: string }
  | undefined {
  const accessKeyId = process.env.PHOTOBOOTH_AWS_ACCESS_KEY_ID?.trim();
  const secretAccessKey = process.env.PHOTOBOOTH_AWS_SECRET_ACCESS_KEY?.trim();
  if (!accessKeyId || !secretAccessKey) return undefined;
  return { accessKeyId, secretAccessKey };
}
