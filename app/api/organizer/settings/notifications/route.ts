import { NextRequest, NextResponse } from 'next/server';
import { getCurrentUser } from '@/lib/auth';
import { adminDb } from '@/lib/firebase/admin';
import { requireOrg } from '@/lib/organizer/context';
import {
  sanitizeOrganizerNotificationPreferences,
  withOrganizerNotificationDefaults,
} from '@/lib/organizer/notificationPreferences';
import { readUserNotifyPref } from '@/lib/notifications/userPreferences';

/**
 * The daily views summary (lib/notifications/daily-views.ts) is a PERSONAL
 * switch, not an org one: each owner, admin or manager turns their own off.
 * It rides along here as `daily_views` so the web form saves it with the rest;
 * it is stored on the caller's users/{uid} (the field the sender reads, and
 * the one the app's settings screen writes directly).
 */
const DAILY_VIEWS_FIELD = 'notify_organizer_daily_views';

/**
 * The acting org's preferences (lib/organizer/context.ts), with the same defaults the web
 * settings page applies. The mobile app reads them here because client rules
 * do not expose the notificationPreferences subcollection.
 */
export async function GET() {
  try {
    const user = await getCurrentUser();

    if (!user?.id) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
    }

    const org = await requireOrg('view');
    if (!org.ok) return org.response;

    const [prefsDoc, userDoc] = await Promise.all([
      adminDb
        .collection('organizers')
        .doc(org.value.orgId)
        .collection('notificationPreferences')
        .doc('main')
        .get(),
      adminDb.collection('users').doc(user.id).get(),
    ]);

    return NextResponse.json({
      preferences: withOrganizerNotificationDefaults(prefsDoc.exists ? prefsDoc.data() : null),
      daily_views: readUserNotifyPref(userDoc.exists ? userDoc.data() : null, DAILY_VIEWS_FIELD),
    });
  } catch (error) {
    console.error('Error reading notification preferences:', error);
    return NextResponse.json(
      { error: 'Failed to read notification preferences' },
      { status: 500 }
    );
  }
}

export async function PUT(request: NextRequest) {
  try {
    const user = await getCurrentUser();

    if (!user?.id) {
      return NextResponse.json(
        { error: 'Unauthorized' },
        { status: 401 }
      );
    }

    const body = await request.json().catch(() => null);
    // Known boolean switches only. This used to merge the raw body into the
    // document, so any field a caller sent was stored.
    const updates = sanitizeOrganizerNotificationPreferences(body);

    // Personal switch: the caller's own account, whatever their org role.
    const dailyViews = body && typeof body.daily_views === 'boolean' ? (body.daily_views as boolean) : null;
    if (dailyViews !== null) {
      await adminDb.collection('users').doc(user.id).set({ [DAILY_VIEWS_FIELD]: dailyViews }, { merge: true });
      if (Object.keys(updates).length === 0) {
        return NextResponse.json({ success: true });
      }
    }

    // Org settings: the owner or a team admin.
    const org = await requireOrg('manage_settings');
    if (!org.ok) return org.response;

    // Update notification preferences in Firestore
    await adminDb
      .collection('organizers')
      .doc(org.value.orgId)
      .collection('notificationPreferences')
      .doc('main')
      .set({
        ...updates,
        updated_at: new Date().toISOString(),
      }, { merge: true });

    return NextResponse.json({ 
      success: true,
      message: 'Notification preferences updated successfully' 
    });
  } catch (error) {
    console.error('Error updating notifications:', error);
    return NextResponse.json(
      { error: 'Failed to update notification preferences' },
      { status: 500 }
    );
  }
}
