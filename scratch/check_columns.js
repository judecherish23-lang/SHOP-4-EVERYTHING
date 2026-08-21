const { createClient } = require('@supabase/supabase-js');

const supabaseUrl = "https://nmfrvwmyvrnpmktkhwaw.supabase.co";
const supabaseAnonKey = "sb_publishable_ni5Ptlzp62tOZ4qK4tKFUg_M6AZNq_5";
const supabase = createClient(supabaseUrl, supabaseAnonKey);

async function check() {
  try {
    const { data: tablesData, error: tablesErr } = await supabase.from('products').select('*').limit(1);
    console.log("Supabase connected successfully.");
  } catch (err) {
    console.error("Check failed:", err);
  }
}

check();
