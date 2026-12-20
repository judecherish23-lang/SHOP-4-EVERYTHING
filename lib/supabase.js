import { createClient } from '@supabase/supabase-js';

const rawUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
const cleanedUrl = rawUrl ? rawUrl.trim().replace(/\/rest\/v1\/?$/i, '').replace(/\/+$/, '') : '';
const supabaseUrl = (cleanedUrl && cleanedUrl.startsWith('http') && !cleanedUrl.includes('undefined')) 
  ? cleanedUrl 
  : "https://nmfrvwmyvrnpmktkhwaw.supabase.co";

const rawKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
const supabaseAnonKey = (rawKey && rawKey.length > 20 && !rawKey.includes('undefined')) 
  ? rawKey 
  : "sb_publishable_ni5Ptlzp62tOZ4qK4tKFUg_M6AZNq_5";

export const supabase = createClient(supabaseUrl, supabaseAnonKey);
