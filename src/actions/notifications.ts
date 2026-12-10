"use server";

import { revalidatePath } from "next/cache";
import { and, eq, isNotNull, isNull } from "drizzle-orm";
import { db } from "@/db";
import { notifications } from "@/db/schema";
import { getCurrentUser } from "@/lib/server";

const NOTIFICATION_TYPES = [
  "approval_requested",
  "approval_approved",
  "approval_rejected",
] as const;
type NotificationType = (typeof NOTIFICATION_TYPES)[number];

function scopedType(formData: FormData): NotificationType | null {
  const value = formData.get("type");
  if (value === null || value === "") return null;
  if (typeof value === "string" && (NOTIFICATION_TYPES as readonly string[]).includes(value)) {
    return value as NotificationType;
  }
  throw new Error("نطاق الإشعارات غير صالح");
}

function userAndTypeConditions(userId: number, formData: FormData) {
  const conditions = [eq(notifications.userId, userId)];
  const type = scopedType(formData);
  if (type) conditions.push(eq(notifications.type, type));
  return conditions;
}

export async function markNotificationRead(formData: FormData): Promise<void> {
  const notificationId = Number(formData.get("notificationId"));
  const user = await getCurrentUser();
  if (!user || !Number.isSafeInteger(notificationId) || notificationId < 1) return;
  await db
    .update(notifications)
    .set({ readAt: new Date().toISOString() })
    .where(and(eq(notifications.id, notificationId), eq(notifications.userId, user.id)));
  revalidatePath("/notifications");
}

/** Mark unread notifications read only inside the page's current type scope. */
export async function markAllNotificationsRead(formData: FormData): Promise<void> {
  const user = await getCurrentUser();
  if (!user) return;
  await db
    .update(notifications)
    .set({ readAt: new Date().toISOString() })
    .where(and(...userAndTypeConditions(user.id, formData), isNull(notifications.readAt)));
  revalidatePath("/notifications");
}

/** Delete read notifications only inside the confirmed, current type scope. */
export async function deleteReadNotifications(formData: FormData): Promise<void> {
  const user = await getCurrentUser();
  if (!user) return;
  await db
    .delete(notifications)
    .where(and(...userAndTypeConditions(user.id, formData), isNotNull(notifications.readAt)));
  revalidatePath("/notifications");
}
