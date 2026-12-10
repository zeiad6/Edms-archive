"use server";

import { randomInt } from "node:crypto";
import { revalidatePath } from "next/cache";
import { cookies } from "next/headers";
import { and, eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { users } from "@/db/schema";
import { getCurrentAuthContext, logAudit } from "@/lib/server";
import { checkPermission } from "@/lib/permissions";
import { hashPassword, sanitizePastedPassword, verifyPassword } from "@/lib/password";
import { isAcceptableNewPassword, MIN_PASSWORD_LENGTH } from "@/lib/password-policy";
import { revokeAllUserSessions } from "@/lib/session-store";
import { SESSION_COOKIE, SESSION_COOKIE_OPTIONS } from "@/lib/session";
import { removeBootstrapCredential } from "@/lib/bootstrap-credentials";

type ActionFailure = { ok: false; error: string; code: 400 | 401 | 403 | 404 | 409 | 500 };
type ActionResult = { ok: true } | ActionFailure;

function failure(error: string, code: ActionFailure["code"] = 400): ActionFailure {
  return { ok: false, error, code };
}

function uniqueViolation(err: unknown, column: "username" | "email"): boolean {
  return (
    err instanceof Error &&
    err.message.includes("UNIQUE constraint failed") &&
    err.message.includes(`users.${column}`)
  );
}

function throwUserError(err: unknown): never {
  if (uniqueViolation(err, "username")) throw new Error("اسم الدخول مستخدم مسبقاً");
  if (uniqueViolation(err, "email")) throw new Error("البريد الإلكتروني مستخدم مسبقاً");
  throw err;
}

async function activeAdminCount(executor: Pick<typeof db, "select">): Promise<number> {
  const [row] = await executor
    .select({ count: sql<number>`CAST(count(*) AS INTEGER)` })
    .from(users)
    .where(and(eq(users.role, "admin"), eq(users.active, 1)));
  return Number(row?.count ?? 0);
}

export async function updateUser(formData: FormData): Promise<ActionResult> {
  const auth = await getCurrentAuthContext();
  const perm = checkPermission(auth?.user ?? null, "users.manage");
  if (!perm.ok) return perm;

  const id = Number(formData.get("id"));
  if (!Number.isInteger(id) || id <= 0) throw new Error("معرّف المستخدم مطلوب");
  const name = String(formData.get("name") || "").trim();
  const email = String(formData.get("email") || "").trim();
  const username = String(formData.get("username") || "").trim().toLowerCase();
  const newPassword = sanitizePastedPassword(String(formData.get("newPassword") || ""));
  if (!name) throw new Error("الاسم الكامل مطلوب");
  if (!email) throw new Error("البريد الإلكتروني مطلوب");
  if (!username) throw new Error("اسم الدخول مطلوب");
  if (newPassword && !isAcceptableNewPassword(newPassword)) {
    throw new Error(`كلمة المرور يجب أن تتكون من ${MIN_PASSWORD_LENGTH} أحرف على الأقل ولا تطابق كلمة المرور المشتركة القديمة`);
  }

  const rawRole = String(formData.get("role") || "staff");
  if (!(["admin", "manager", "staff"] as string[]).includes(rawRole)) {
    return failure("دور المستخدم غير صالح");
  }
  const role = rawRole as "admin" | "manager" | "staff";
  const dept = formData.get("departmentId");
  const active = formData.get("active") === "on" ? 1 : 0;

  try {
    const result = await db.transaction(async (tx): Promise<ActionResult> => {
      const [target] = await tx.select().from(users).where(eq(users.id, id)).limit(1);
      if (!target) return failure("المستخدم غير موجود", 404);

      const isSelf = id === auth!.user.id || id === auth!.actor.id;
      if (isSelf && (role !== "admin" || active !== 1)) {
        return failure("لا يمكنك إزالة صلاحية الإدارة أو تعطيل حسابك الحالي", 409);
      }
      if (newPassword && target.passwordHash && verifyPassword(newPassword, target.passwordHash)) {
        return failure("كلمة المرور الجديدة يجب أن تختلف عن الحالية", 409);
      }

      const removesActiveAdmin =
        target.role === "admin" && target.active === 1 && (role !== "admin" || active !== 1);
      if (removesActiveAdmin && (await activeAdminCount(tx)) <= 1) {
        return failure("لا يمكن إجراء هذا التغيير لأنه لا يترك أي مدير نظام نشط", 409);
      }

      await tx
        .update(users)
        .set({
          name,
          email,
          username,
          jobTitle: String(formData.get("jobTitle") || "") || null,
          role,
          departmentId: dept ? Number(dept) : null,
          active,
          ...(newPassword
            ? { passwordHash: hashPassword(newPassword), mustChangePassword: 1 }
            : {}),
        })
        .where(eq(users.id, id));

      if (newPassword || (target.active === 1 && active === 0)) {
        await revokeAllUserSessions(id, tx);
      }
      return { ok: true };
    });

    if (!result.ok) return result;
  } catch (err) {
    throwUserError(err);
  }

  await logAudit({
    userId: auth!.actor.id,
    userName: auth!.actor.name,
    action: "user.update",
    entityType: "user",
    entityId: id,
    details: `تحديث بيانات المستخدم: ${name}`,
  });
  revalidatePath("/users");
  return { ok: true };
}

/** Soft-deactivate an account; historical documents and audit references stay intact. */
export async function deleteUser(formData: FormData): Promise<ActionResult> {
  const auth = await getCurrentAuthContext();
  const perm = checkPermission(auth?.user ?? null, "users.manage");
  if (!perm.ok) return perm;

  const id = Number(formData.get("id"));
  if (!Number.isInteger(id) || id <= 0) return failure("معرّف المستخدم مطلوب");

  const result = await db.transaction(async (tx): Promise<ActionResult> => {
    const [target] = await tx.select().from(users).where(eq(users.id, id)).limit(1);
    if (!target) return failure("المستخدم غير موجود", 404);
    if (id === auth!.user.id || id === auth!.actor.id) {
      return failure("لا يمكنك تعطيل حسابك الحالي", 409);
    }
    if (target.role === "admin" && target.active === 1 && (await activeAdminCount(tx)) <= 1) {
      return failure("لا يمكن تعطيل آخر مدير نظام نشط", 409);
    }
    if (target.active === 0) return { ok: true };

    await tx.update(users).set({ active: 0 }).where(eq(users.id, id));
    await revokeAllUserSessions(id, tx);
    return { ok: true };
  });
  if (!result.ok) return result;

  await logAudit({
    userId: auth!.actor.id,
    userName: auth!.actor.name,
    action: "user.deactivate",
    entityType: "user",
    entityId: id,
    details: "تعطيل مستخدم مع الاحتفاظ بسجلاته التاريخية",
  });
  revalidatePath("/users");
  return { ok: true };
}

export async function createUser(formData: FormData): Promise<ActionResult> {
  const auth = await getCurrentAuthContext();
  const perm = checkPermission(auth?.user ?? null, "users.manage");
  if (!perm.ok) return perm;

  const name = String(formData.get("name") || "").trim();
  const email = String(formData.get("email") || "").trim();
  const username = String(formData.get("username") || "").trim().toLowerCase();
  const password = sanitizePastedPassword(String(formData.get("password") || ""));
  if (!name) throw new Error("الاسم الكامل مطلوب");
  if (!email) throw new Error("البريد الإلكتروني مطلوب");
  if (!username) throw new Error("اسم الدخول مطلوب");
  if (!isAcceptableNewPassword(password)) {
    throw new Error(`كلمة المرور يجب أن تتكون من ${MIN_PASSWORD_LENGTH} أحرف على الأقل ولا تطابق كلمة المرور المشتركة القديمة`);
  }
  const rawRole = String(formData.get("role") || "staff");
  if (!(["admin", "manager", "staff"] as string[]).includes(rawRole)) {
    return failure("دور المستخدم غير صالح");
  }

  const dept = formData.get("departmentId");
  const colors = ["#4f46e5", "#059669", "#d97706", "#0ea5e9", "#be123c", "#7c3aed", "#6366f1"];
  let row: { id: number } | undefined;
  try {
    [row] = await db
      .insert(users)
      .values({
        name,
        username,
        email,
        jobTitle: String(formData.get("jobTitle") || "") || null,
        role: rawRole as "admin" | "manager" | "staff",
        departmentId: dept ? Number(dept) : null,
        avatarColor: colors[randomInt(colors.length)],
        passwordHash: hashPassword(password),
        mustChangePassword: 1,
        active: 1,
      })
      .returning({ id: users.id });
  } catch (err) {
    throwUserError(err);
  }

  await logAudit({
    userId: auth!.actor.id,
    userName: auth!.actor.name,
    action: "user.create",
    entityType: "user",
    entityId: row?.id,
    details: `إضافة مستخدم: ${name}`,
  });
  revalidatePath("/users");
  return { ok: true };
}

/** Change the effective user's own password and revoke every session for it. */
export async function changePassword(formData: FormData): Promise<ActionResult> {
  const auth = await getCurrentAuthContext();
  if (!auth) return failure("يجب تسجيل الدخول", 401);

  const current = sanitizePastedPassword(String(formData.get("currentPassword") || ""));
  const next = sanitizePastedPassword(String(formData.get("newPassword") || ""));
  const confirm = sanitizePastedPassword(String(formData.get("confirmPassword") || ""));
  if (!auth.user.passwordHash || !verifyPassword(current, auth.user.passwordHash)) {
    return failure("كلمة المرور الحالية غير صحيحة", 403);
  }
  if (next === current || verifyPassword(next, auth.user.passwordHash)) {
    return failure("كلمة المرور الجديدة يجب أن تختلف عن الحالية", 409);
  }
  if (!isAcceptableNewPassword(next)) {
    return failure(`كلمة المرور يجب أن تتكون من ${MIN_PASSWORD_LENGTH} أحرف على الأقل ولا تطابق كلمة المرور المشتركة القديمة`);
  }
  if (confirm && next !== confirm) return failure("تأكيد كلمة المرور غير مطابق");

  await db.transaction(async (tx) => {
    await tx
      .update(users)
      .set({ passwordHash: hashPassword(next), mustChangePassword: 0 })
      .where(eq(users.id, auth!.user.id));
    await revokeAllUserSessions(auth!.user.id, tx);
  });

  try {
    await removeBootstrapCredential({ userId: auth.user.id, username: auth.user.username });
  } catch {
    return failure("تم تغيير كلمة المرور لكن تعذر حذف بيانات التهيئة المحلية", 500);
  }

  await logAudit({
    userId: auth.actor.id,
    userName: auth.actor.name,
    action: "user.change_password",
    entityType: "user",
    entityId: auth.user.id,
    details: "تغيير كلمة المرور وإلغاء الجلسات السابقة",
  });
  const store = await cookies();
  store.set(SESSION_COOKIE, "", { ...SESSION_COOKIE_OPTIONS, maxAge: 0 });
  revalidatePath("/", "layout");
  return { ok: true };
}
