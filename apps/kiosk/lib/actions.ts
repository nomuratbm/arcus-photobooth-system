"use server";

import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import {
  SESSION_COOKIE,
  adminCookieOptions,
  checkLoginRateLimit,
  clearLoginAttempts,
  createAdminSessionToken,
  isValidAdminPattern,
  recordFailedLoginAttempt,
} from "@/lib/auth";

async function resolveClientKey(): Promise<string> {
  const requestHeaders = await headers();
  const forwardedFor = requestHeaders.get("x-forwarded-for");
  const firstHop = forwardedFor?.split(",")[0]?.trim();
  const realIp = requestHeaders.get("x-real-ip")?.trim();
  const raw = firstHop || realIp || "local";
  return raw.slice(0, 128);
}

export async function loginAdmin(formData: FormData): Promise<void> {
  const clientKey = await resolveClientKey();
  const limit = checkLoginRateLimit(clientKey);
  if (!limit.allowed) {
    redirect("/print?error=rate_limit");
  }

  if (!isValidAdminPattern(formData.get("pattern"))) {
    recordFailedLoginAttempt(clientKey);
    redirect("/print?error=1");
  }

  clearLoginAttempts(clientKey);
  const jar = await cookies();
  jar.set(SESSION_COOKIE, createAdminSessionToken(), adminCookieOptions());
  redirect("/print");
}

export async function logoutAdmin(): Promise<void> {
  const jar = await cookies();
  jar.delete(SESSION_COOKIE);
  redirect("/print");
}
