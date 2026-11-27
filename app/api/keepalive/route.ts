import { NextResponse } from 'next/server';
import { supabase } from '../../../lib/supabase';

export const dynamic = 'force-dynamic';

/**
 * Keep-alive endpoint to prevent Supabase free-tier projects from pausing after 7 days of inactivity.
 */
export async function GET() {
  try {
    const { data, error } = await supabase
      .from('store_settings')
      .select('id')
      .limit(1);

    if (error) {
      return NextResponse.json(
        { ok: false, error: error.message, timestamp: new Date().toISOString() },
        { status: 500 }
      );
    }

    return NextResponse.json({
      ok: true,
      active: true,
      recordsChecked: data?.length ?? 0,
      timestamp: new Date().toISOString(),
    });
  } catch (err: any) {
    return NextResponse.json(
      { ok: false, error: err?.message || 'Keep-alive error', timestamp: new Date().toISOString() },
      { status: 500 }
    );
  }
}
