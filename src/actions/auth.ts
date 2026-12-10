"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { cookies, headers } from "next/headers";
import { eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { users } from "@/db/schema";
import { hashPassword, sanitizePastedPassword, verifyPassword } from "@/lib/password";
import { isAcceptableNewPassword, MIN_PASSWORD_LENGTH } from "@/lib/password-policy";
import { clearLoginFailures, loginThrottleKey, loginThrottled, recordLoginFailure } from "@/lib/login-throttle";
import { getCurrentAuthContext, logAudit } from "@/lib/server";
import { SESSION_COOKIE, SESSION_COOKIE_OPTIONS } from "@/lib/session";
import {
  createServerSession,
  revokeAllUserSessions,
  revokeSessionCookie,
  setSessionEffectiveUser,
} from "@/lib/session-store";
import { removeBootstrapCredential } from "@/lib/bootstrap-credentials";

interface LoginActionState {
  error?: string;
  mustChange?: boolean;
  success?: string;
  /** The hash changed but owner-only credential cleanup still needs a retry. */
  passwordChanged?: boolean;
}

/** Best-effort client IP for the single-process login throttle. */
async function getClientIp(): Promise<string> {
  const h = await headers();
  const forwarded = h.get("x-forwarded-for");
  if (forwarded) {
    const first = forwarded.split(",")[0]?.trim();
    if (first) return first;
  }
  const realIp = h.get("x-real-ip");
  if (realIp?.trim()) return realIp.trim();
  return "unknown";
}

export async function logoutUser() {
  const store = await cookies();
  // Revoke on the server before removing the browser copy. If revocation
  // fails, the error is surfaced and the cookie is not silently discarded.
  await revokeSessionCookie(store.get(SESSION_COOKIE)?.value);
  store.set(SESSION_COOKIE, "", { ...SESSION_COOKIE_OPTIONS, maxAge: 0 });
  revalidatePath("/", "layout");
  redirect("/login");
}

/**
 * Administrator impersonation. Anonymous account picking and password-less
 * identity switching are intentionally not supported. The random session id
 * remains stable, its effective user changes, and actorId continues to identify
 * the real administrator for every subsequent request and audit entry.
 */
export async function switchUser(
  prevState: { error?: string } | undefined,
  formData: FormData,
): Promise<{ error?: string }> {
  const auth = await getCurrentAuthContext();
  if (!auth || auth.actor.role !== "admin") {
    return { error: "ليس لديك صلاحية لتبديل الهوية" };
  }

  const id = Number(formData.get("userId"));
  if (!Number.isInteger(id) || id <= 0) return { error: "المستخدم غير صالح" };
  const [target] = await db.select().from(users).where(eq(users.id, id)).limit(1);
  if (!target) return { error: "المستخدم غير موجود" };
  if (!target.active) return { error: "هذا الحساب معطّل. تواصل مع مدير النظام." };

  await setSessionEffectiveUser(auth.session.id, target.id);
  await logAudit({
    userId: auth.actor.id,
    userName: auth.actor.name,
    action: "auth.switch_user",
    entityType: "user",
    entityId: target.id,
    details: `تبديل الهوية إلى: ${target.name}`,
  });
  revalidatePath("/", "layout");
  return {};
}

/** Username + password login with a credential-verified forced-change step. */
export async function loginUser(
  prevState: LoginActionState | undefined,
  formData: FormData,
): Promise<LoginActionState> {
  const username = String(formData.get("username") || "").trim().toLowerCase();
  const password = sanitizePastedPassword(String(formData.get("password") || ""));

  const ip = await getClientIp();
  const throttleKey = loginThrottleKey(username || "?", ip);
  if (loginThrottled(throttleKey)) {
    return { error: "محاولات كثيرة — حاول مجدداً بعد 10 دقائق" };
  }

  const [user] = await db
    .select()
    .from(users)
    .where(sql`lower(${users.username}) = ${username}`)
    .limit(1);
  if (!user?.passwordHash || !verifyPassword(password, user.passwordHash)) {
    recordLoginFailure(throttleKey);
    return { error: "اسم المستخدم أو كلمة المرور غير صحيحة" };
  }
  clearLoginFailures(throttleKey);
  if (!user.active) return { error: "هذا الحساب معطّل. تواصل مع مدير النظام." };

  if (user.mustChangePassword === 1) {
    const next = sanitizePastedPassword(String(formData.get("newPassword") || ""));
    const confirm = sanitizePastedPassword(String(formData.get("confirmPassword") || ""));
    if (!next) return { error: "يجب تغيير كلمة المرور المؤقتة أولاً", mustChange: true };
    if (next === password || verifyPassword(next, user.passwordHash)) {
      return { error: "كلمة المرور الجديدة يجب أن تختلف عن الحالية", mustChange: true };
    }
    if (!isAcceptableNewPassword(next)) {
      return {
        error: `كلمة المرور الجديدة يجب أن تتكون من ${MIN_PASSWORD_LENGTH} أحرف على الأقل ولا تطابق كلمة المرور المشتركة القديمة`,
        mustChange: true,
      };
    }
    if (next !== confirm) return { error: "تأكيد كلمة المرور غير مطابق", mustChange: true };

    try {
      await db.transaction(async (tx) => {
        await tx
          .update(users)
          .set({ passwordHash: hashPassword(next), mustChangePassword: 0 })
          .where(eq(users.id, user.id));
        await revokeAllUserSessions(user.id, tx);
      });
    } catch {
      return { error: "تعذر حفظ كلمة المرور الجديدة؛ لم تكتمل العملية", mustChange: true };
    }

    try {
      await removeBootstrapCredential({ userId: user.id, username: user.username });
    } catch {
      // The new hash is already committed. Say so explicitly instead of
      // claiming complete success while an old plaintext entry remains.
      return {
        error: "تم تغيير كلمة المرور، لكن تعذر حذف بيانات التهيئة المحلية. استخدم كلمة المرور الجديدة لإعادة المحاولة وإكمال التنظيف.",
        passwordChanged: true,
      };
    }

    await logAudit({
      userId: user.id,
      userName: user.name,
      action: "user.change_password",
      entityType: "user",
      entityId: user.id,
      details: "تغيير كلمة المرور (أول تسجيل دخول)",
    });
    return { success: "تم تغيير كلمة المرور، سجّل دخولك" };
  }

  // Also retries a previously failed cleanup after a successful forced change.
  // No session is issued until that owner-only plaintext entry is removed.
  try {
    await removeBootstrapCredential({ userId: user.id, username: user.username });
  } catch {
    return { error: "تعذر إكمال تنظيف بيانات التهيئة المحلية؛ لم يتم إنشاء جلسة" };
  }

  const session = await createServerSession(user.id);
  const store = await cookies();
  store.set(SESSION_COOKIE, session.cookieValue, {
    ...SESSION_COOKIE_OPTIONS,
    expires: new Date(session.expiresAt),
  });
  revalidatePath("/", "layout");
  redirect("/");
}
