'use client';
import { useState } from 'react';
import { supabase } from '../../lib/supabase';

export default function TrackOrderPage() {
  const [email, setEmail] = useState('');
  const [orders, setOrders] = useState<any[]>([]);
  const [loading, setLoading] = useState(false);

  const handleSearch = async () => {
    if (!email.trim()) return;
    setLoading(true);
    const { data, error } = await supabase
      .from('orders')
      .select('*')
      .eq('user_email', email.trim().toLowerCase())
      .order('created_at', { ascending: false });
    if (data) setOrders(data);
    setLoading(false);
  };

  return (
    <div style={{ minHeight: '100vh', background: '#050308', color: '#ffffff', padding: '40px 20px', fontFamily: 'sans-serif' }}>
      <div style={{ maxWidth: '600px', margin: '0 auto' }}>
        <h1 style={{ color: '#c084fc', fontSize: '1.8rem', fontWeight: '900' }}>Track Your Order</h1>
        <p style={{ color: '#c4b5fd', marginBottom: '20px' }}>Enter the email you used to place the order.</p>
        <div style={{ display: 'flex', gap: '10px', marginBottom: '30px' }}>
          <input
            type="email"
            value={email}
            onChange={e => setEmail(e.target.value)}
            placeholder="you@email.com"
            style={{ flex: 1, padding: '10px', borderRadius: '8px', background: '#0d0814', border: '1px solid rgba(168, 85, 247, 0.35)', color: '#fff' }}
          />
          <button onClick={handleSearch} style={{ padding: '10px 20px', background: '#9333ea', color: '#fff', border: 'none', borderRadius: '8px', fontWeight: 'bold', cursor: 'pointer' }}>
            {loading ? 'Loading...' : 'Search'}
          </button>
        </div>

        {orders.length === 0 && !loading && email && (
          <p style={{ color: '#a1a1aa' }}>No orders found for that email.</p>
        )}

        {orders.map(order => (
          <div key={order.id} style={{ background: '#0d0814', borderRadius: '12px', padding: '16px', marginBottom: '12px', border: '1px solid rgba(168, 85, 247, 0.25)' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between' }}>
              <strong style={{ color: '#c084fc' }}>Order #{order.id}</strong>
              <span style={{ color: order.status === 'Pending' ? '#a855f7' : '#c084fc', fontWeight: 'bold' }}>{order.status}</span>
            </div>
            <div style={{ marginTop: '8px', fontSize: '0.9rem', color: '#cbd5e1' }}>
              <div>Date: {new Date(order.created_at).toLocaleString()}</div>
              <div>Total: ₦{order.grand_total?.toLocaleString()}</div>
              <div>Items: {order.items?.length || 0}</div>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}