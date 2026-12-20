-- =======================================================
--  SHOP4EVERYTHING DATABASE SECURITY POLICY (RLS)
--  Guarantees that only the authorized admins can upload,
--  edit, delete products, settings, or send broadcasts.
-- =======================================================

-- Enable Row Level Security (RLS) on all core tables
ALTER TABLE products ENABLE ROW LEVEL SECURITY;
ALTER TABLE store_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE broadcasts ENABLE ROW LEVEL SECURITY;
ALTER TABLE store_users ENABLE ROW LEVEL SECURITY;
ALTER TABLE orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE reviews ENABLE ROW LEVEL SECURITY;

-- Clean up any existing policies to avoid conflicts
DROP POLICY IF EXISTS "Allow public read on products" ON products;
DROP POLICY IF EXISTS "Allow admin write on products" ON products;
DROP POLICY IF EXISTS "Allow public read on store settings" ON store_settings;
DROP POLICY IF EXISTS "Allow admin write on store settings" ON store_settings;
DROP POLICY IF EXISTS "Allow public read on broadcasts" ON broadcasts;
DROP POLICY IF EXISTS "Allow admin write on broadcasts" ON broadcasts;
DROP POLICY IF EXISTS "Allow insert/upsert for users" ON store_users;
DROP POLICY IF EXISTS "Allow read store users" ON store_users;
DROP POLICY IF EXISTS "Allow users to update own profile" ON store_users;
DROP POLICY IF EXISTS "Allow any user to place orders" ON orders;
DROP POLICY IF EXISTS "Allow read orders" ON orders;
DROP POLICY IF EXISTS "Allow admin update orders" ON orders;
DROP POLICY IF EXISTS "Allow public read on reviews" ON reviews;
DROP POLICY IF EXISTS "Allow users to add reviews" ON reviews;

-- ==========================================
--  1. PRODUCTS SECURITY POLICIES
-- ==========================================
-- Allow anyone (public/anon) to browse/read products
CREATE POLICY "Allow public read on products" ON products 
    FOR SELECT TO public USING (true);

-- Allow only the two authorized admins to write/edit/delete products (case-insensitive email check)
CREATE POLICY "Allow admin write on products" ON products 
    FOR ALL TO authenticated 
    USING (lower(coalesce(auth.jwt() ->> 'email', '')) IN ('darlingjude9@gmail.com', 'judecherish233@gmail.com'))
    WITH CHECK (lower(coalesce(auth.jwt() ->> 'email', '')) IN ('darlingjude9@gmail.com', 'judecherish233@gmail.com'));

-- ==========================================
--  2. STORE_SETTINGS SECURITY POLICIES
-- ==========================================
-- Allow anyone to view store settings (logo, delivery fee, currency)
CREATE POLICY "Allow public read on store settings" ON store_settings 
    FOR SELECT TO public USING (true);

-- Allow only admins to modify store settings
CREATE POLICY "Allow admin write on store settings" ON store_settings 
    FOR ALL TO authenticated 
    USING (auth.jwt() ->> 'email' IN ('darlingjude9@gmail.com', 'judecherish233@gmail.com'))
    WITH CHECK (auth.jwt() ->> 'email' IN ('darlingjude9@gmail.com', 'judecherish233@gmail.com'));

-- ==========================================
--  3. BROADCASTS SECURITY POLICIES
-- ==========================================
-- Allow anyone to read broadcast/ticker announcements
CREATE POLICY "Allow public read on broadcasts" ON broadcasts 
    FOR SELECT TO public USING (true);

-- Allow only admins to write or delete broadcasts
CREATE POLICY "Allow admin write on broadcasts" ON broadcasts 
    FOR ALL TO authenticated 
    USING (auth.jwt() ->> 'email' IN ('darlingjude9@gmail.com', 'judecherish233@gmail.com'))
    WITH CHECK (auth.jwt() ->> 'email' IN ('darlingjude9@gmail.com', 'judecherish233@gmail.com'));

-- ==========================================
--  4. STORE_USERS SECURITY POLICIES
-- ==========================================
-- Allow registration insert of new users
CREATE POLICY "Allow insert/upsert for users" ON store_users 
    FOR INSERT TO public 
    WITH CHECK (true);

-- Allow users to browse user profiles (for uploader lists in admin panels)
CREATE POLICY "Allow read store users" ON store_users 
    FOR SELECT TO public USING (true);

-- Allow users to update their own wishlist/cart, and admins to edit eligibility role for anyone
CREATE POLICY "Allow users to update own profile" ON store_users 
    FOR UPDATE TO authenticated 
    USING (auth.jwt() ->> 'email' = email OR auth.jwt() ->> 'email' IN ('darlingjude9@gmail.com', 'judecherish233@gmail.com'))
    WITH CHECK (auth.jwt() ->> 'email' = email OR auth.jwt() ->> 'email' IN ('darlingjude9@gmail.com', 'judecherish233@gmail.com'));

-- ==========================================
--  5. ORDERS SECURITY POLICIES
-- ==========================================
-- Allow any customer to place an order
CREATE POLICY "Allow any user to place orders" ON orders 
    FOR INSERT TO public 
    WITH CHECK (true);

-- Allow users to read their own orders, and admins to read all orders
CREATE POLICY "Allow read orders" ON orders 
    FOR SELECT TO public 
    USING (auth.jwt() ->> 'email' = email OR auth.jwt() ->> 'email' IN ('darlingjude9@gmail.com', 'judecherish233@gmail.com'));

-- Allow only admins to update order status details
CREATE POLICY "Allow admin update orders" ON orders 
    FOR UPDATE TO authenticated 
    USING (auth.jwt() ->> 'email' IN ('darlingjude9@gmail.com', 'judecherish233@gmail.com'))
    WITH CHECK (auth.jwt() ->> 'email' IN ('darlingjude9@gmail.com', 'judecherish233@gmail.com'));

-- ==========================================
--  6. REVIEWS SECURITY POLICIES
-- ==========================================
-- Allow public viewing of reviews
CREATE POLICY "Allow public read on reviews" ON reviews 
    FOR SELECT TO public USING (true);

-- Allow verified logged-in users to post reviews under their own email
CREATE POLICY "Allow users to add reviews" ON reviews 
    FOR INSERT TO authenticated 
    WITH CHECK (auth.jwt() ->> 'email' = user_email);
