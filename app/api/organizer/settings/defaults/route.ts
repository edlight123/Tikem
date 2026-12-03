import { NextRequest, NextResponse } from 'next/server';
import { getCurrentUser } from '@/lib/auth';
import { adminDb } from '@/lib/firebase/admin';
import { requireOrg } from '@/lib/organizer/context';
import { eventDefaultOptions, readEventDefaults } from '@/lib/organizer/eventDefaults';

/**
 * GET: the acting org's event defaults, for the app's settings screen (a team
 * admin cannot read organizers/{orgId} from the client). Same gate as PUT, and
 * only the default_* fields, never the rest of the doc.
 */
export async function GET() {
  try {
    const org = await requireOrg('manage_settings');
    if (!org.ok) return org.response;
    const snap = await adminDb.collection('organizers').doc(org.value.orgId).get();
    // The values plus the choices the website's form offers, so the app's
    // settings screen shows the same lists (lib/organizer/eventDefaults).
    return NextResponse.json(
      { ...readEventDefaults(snap.exists ? snap.data() : null), options: eventDefaultOptions() },
      { headers: { 'Cache-Control': 'private, no-store' } }
    );
  } catch (error) {
    console.error('Error loading defaults:', error);
    return NextResponse.json({ error: 'Failed to load defaults' }, { status: 500 });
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

    // The acting org's defaults: its owner or a team admin.
    const org = await requireOrg('manage_settings');
    if (!org.ok) return org.response;

    const body = await request.json();
    const {
      default_city,
      default_country,
      default_timezone,
      default_currency,
      default_categories,
    } = body;

    // Update organizer defaults in Firestore
    await adminDb.collection('organizers').doc(org.value.orgId).set({
      default_city: default_city || '',
      default_country: default_country || 'Haiti',
      default_timezone: default_timezone || 'America/Port-au-Prince',
      default_currency: default_currency || 'HTG',
      default_categories: default_categories || [],
      updated_at: new Date().toISOString(),
    }, { merge: true });

    return NextResponse.json({ 
      success: true,
      message: 'Event defaults updated successfully' 
    });
  } catch (error) {
    console.error('Error updating defaults:', error);
    return NextResponse.json(
      { error: 'Failed to update defaults' },
      { status: 500 }
    );
  }
}
