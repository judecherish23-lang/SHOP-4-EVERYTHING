'use client';

import { useState, useEffect, ChangeEvent } from 'react';
import { supabase } from '../lib/supabase';
import Link from 'next/link';
import Head from 'next/head';

// --- CLIENT-SIDE IMAGE COMPRESSOR UTILITY ---
const compressImageFile = (file: File, quality: number = 0.7, maxWidth: number = 1000): Promise<string> => {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.readAsDataURL(file);
    reader.onload = (event) => {
      const img = new Image();
      img.src = event.target?.result as string;
      img.onload = () => {
        const canvas = document.createElement('canvas');
        let width = img.width;
        let height = img.height;

        if (width > maxWidth) {
          height = Math.round((height * maxWidth) / width);
          width = maxWidth;
        }

        canvas.width = width;
        canvas.height = height;

        const ctx = canvas.getContext('2d');
        if (!ctx) {
          reject(new Error('Failed to process image canvas context.'));
          return;
        }

        ctx.drawImage(img, 0, 0, width, height);
        const compressedDataUrl = canvas.toDataURL('image/jpeg', quality);
        resolve(compressedDataUrl);
      };
      img.onerror = (error) => reject(error);
    };
    reader.onerror = (error) => reject(error);
  });
};

// --- HELPER TO UPLOAD IMAGE TO SUPABASE STORAGE BUCKET ---
const uploadBase64ToStorage = async (base64: string, fileName: string): Promise<string> => {
  // If it's already a public web URL (e.g. from Unsplash or previous upload), return as is
  if (!base64 || !base64.startsWith('data:image')) return base64;

  try {
    const response = await fetch(base64);
    const blob = await response.blob();

    const { data, error } = await supabase.storage
      .from('product-images')
      .upload(`public/${fileName}.jpg`, blob, {
        contentType: 'image/jpeg',
        upsert: true,
      });

    if (error) {
      console.error('Storage upload error:', error.message);
      return base64; // Fallback
    }

    const { data: publicUrlData } = supabase.storage
      .from('product-images')
      .getPublicUrl(data.path);

    return publicUrlData.publicUrl;
  } catch (err) {
    console.error('Storage helper failed:', err);
    return base64;
  }
};

interface BulkPhotoItem {
  id: string;
  filename: string;
  dataUrl: string;
  selected: boolean;
  groupId: string;
  colorLabel: string;
  shapeHash: number[];
  title: string;
  category: string;
  price: string;
  originalPrice: string;
  description: string;
  caption: string;
}

// Compute grayscale 8x8 shape fingerprint (ignores color!) + dominant color name for color-variant grouping
const analyzeImageForGrouping = (dataUrl: string): Promise<{ shapeHash: number[]; colorLabel: string }> => {
  return new Promise((resolve) => {
    const img = new Image();
    img.src = dataUrl;
    img.onload = () => {
      const canvas = document.createElement('canvas');
      canvas.width = 8;
      canvas.height = 8;
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        resolve({ shapeHash: new Array(64).fill(0), colorLabel: 'Variant' });
        return;
      }
      ctx.drawImage(img, 0, 0, 8, 8);
      const data = ctx.getImageData(0, 0, 8, 8).data;
      const grays: number[] = [];
      let rSum = 0, gSum = 0, bSum = 0, count = 0;
      for (let i = 0; i < data.length; i += 4) {
        const r = data[i], g = data[i + 1], b = data[i + 2];
        grays.push(0.299 * r + 0.587 * g + 0.114 * b);
        const px = i / 4;
        const x = px % 8, y = Math.floor(px / 8);
        if (x >= 2 && x <= 5 && y >= 2 && y <= 5) {
          rSum += r; gSum += g; bSum += b; count++;
        }
      }
      const mean = grays.reduce((a, b) => a + b, 0) / grays.length || 1;
      const std = Math.sqrt(grays.reduce((a, b) => a + (b - mean) ** 2, 0) / grays.length) || 1;
      const shapeHash = grays.map(v => (v - mean) / std);

      const rAvg = rSum / (count || 1), gAvg = gSum / (count || 1), bAvg = bSum / (count || 1);
      let colorLabel = 'Classic';
      if (rAvg < 55 && gAvg < 55 && bAvg < 55) colorLabel = 'Black';
      else if (rAvg > 205 && gAvg > 205 && bAvg > 205) colorLabel = 'White';
      else if (Math.abs(rAvg - gAvg) < 20 && Math.abs(gAvg - bAvg) < 20) colorLabel = 'Gray';
      else if (rAvg > gAvg + 35 && bAvg > gAvg + 25) colorLabel = 'Purple';
      else if (rAvg > gAvg + 40 && rAvg > bAvg + 40) colorLabel = 'Red';
      else if (bAvg > rAvg + 35 && bAvg > gAvg + 20) colorLabel = 'Blue';
      else if (gAvg > rAvg + 25 && gAvg > bAvg + 25) colorLabel = 'Green';
      else if (rAvg > 170 && gAvg > 130 && bAvg < 100) colorLabel = 'Gold/Brown';

      resolve({ shapeHash, colorLabel });
    };
    img.onerror = () => resolve({ shapeHash: new Array(64).fill(0), colorLabel: 'Variant' });
  });
};

const shapeDistance = (a: number[], b: number[]): number => {
  if (!a.length || a.length !== b.length) return 999;
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += Math.abs(a[i] - b[i]);
  return sum / a.length;
};

const extractPriceFromText = (text: string): string => {
  if (!text) return '';
  const kMatch = text.match(/(?:₦|NGN|N)?\s*(\d+(?:\.\d+)?)\s*k\b/i);
  if (kMatch) return String(Math.round(parseFloat(kMatch[1]) * 1000));
  const numMatch = text.match(/(?:₦|NGN)\s*([\d,]{3,})/i) || text.match(/\b(\d{1,3}(?:,\d{3})+)\b/);
  if (numMatch) return numMatch[1].replace(/,/g, '');
  return '';
};

interface Product {
  id: number;
  title: string;
  category: string;
  price: number;
  originalPrice?: number | null;
  image: string;
  images?: string[]; // <-- Upgraded to support multiple color variant images
  tag: string;
  description: string;
  addedBy?: string | null;
}

interface CartItem {
  product: Product;
  quantity: number;
  selectedColorImage?: string;
  selectedColorIndex?: number;
  addedAt?: string; // Tracks exactly when an item was added
  isPaid?: boolean; // Marks items already paid for by the user
  paidAt?: string;  // Timestamp when payment was clicked
}

interface User {
  email: string;
  role: string;
  isEligibleToUpload: boolean;
  current_cart?: CartItem[]; // New: Syncs the live cart to the cloud
}

interface BroadcastEntry {
  id: number;
  subject: string;
  message: string;
  sentBy: string;
  created_at: string;
}

interface StoreSettings {
  id?: number;
  storeName: string;
  storeTagline: string;
  storeLogoUrl: string;
  primaryPhone: string;
  backupPhone: string;
  supportEmail: string;
  currencySymbol: string;
  deliveryFee: number;
  socialInstagram: string;
  socialTwitter: string;
  socialFacebook: string;
  maintenanceMode: boolean;
}

type BeforeInstallPromptEvent = Event & {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
};

export default function Home() {
  // --- STATE ---
  const adminEmails = ['darlingjude9@gmail.com', 'judecherish233@gmail.com'];
  
  const [products, setProducts] = useState<Product[]>([]);
  const [cart, setCart] = useState<CartItem[]>([]);
  const [registeredUsers, setRegisteredUsers] = useState<User[]>([]);
  const [broadcasts, setBroadcasts] = useState<BroadcastEntry[]>([]);
  const [activeBroadcast, setActiveBroadcast] = useState<BroadcastEntry | null>(null);
  const [settings, setSettings] = useState<StoreSettings>({
    storeName: 'SHOP4EVERYTHING',
    storeTagline: 'Online Varieties, Wares & Decor',
    storeLogoUrl: '',
    primaryPhone: '2349042797233',
    backupPhone: '2348066295944',
    supportEmail: 'support@shop4everything.com',
    currencySymbol: '₦',
    deliveryFee: 0,
    socialInstagram: '',
    socialTwitter: '',
    socialFacebook: '',
    maintenanceMode: false
  });

  const [selectedCategory, setSelectedCategory] = useState('All');
  const [searchQuery, setSearchQuery] = useState('');
  const [sortOrder, setSortOrder] = useState('default');
const [reviews, setReviews] = useState<Record<number, any[]>>({});
  const [showReviewModal, setShowReviewModal] = useState(false);
  const [reviewProductId, setReviewProductId] = useState<number | null>(null);
  const [newRating, setNewRating] = useState(5);
  const [newComment, setNewComment] = useState('');
  const [viewingReviewProductId, setViewingReviewProductId] = useState<number | null>(null);

const [wishlist, setWishlist] = useState<Product[]>([]);

  const [storeOrders, setStoreOrders] = useState<any[]>([]);
  const [seenOrderIds, setSeenOrderIds] = useState<string[]>([]);
  const [isNotifModalOpen, setIsNotifModalOpen] = useState(false);
  const [liveOrderToast, setLiveOrderToast] = useState<any | null>(null);
 const [totalVisits, setTotalVisits] = useState(0);

  useEffect(() => {
    const fetchVisits = async () => {
      try {
        const { count, error } = await supabase.from('page_views').select('*', { count: 'exact', head: true });
        if (!error && count !== null) setTotalVisits(count);
      } catch {}
    };
    fetchVisits();
  }, []);

  useEffect(() => {
    const logView = async () => {
      try {
        await supabase.from('page_views').insert({
          page: window.location.pathname,
          user_email: currentUser?.email || null
        });
      } catch {}
    };
    logView();
  }, []);

  // UI States
const [isCartOpen, setIsCartOpen] = useState(false);
const [isDashboardOpen, setIsDashboardOpen] = useState(false);
const [dashboardSection, setDashboardSection] = useState<'overview' | 'shop' | 'orders' | 'user_carts' | 'customers' | 'founder' | 'broadcast' | 'settings' | 'account' | 'policy'>('overview');

// Tracking Email Dispatcher States
const [isTrackingModalOpen, setIsTrackingModalOpen] = useState(false);
const [trackingEmail, setTrackingEmail] = useState('');
const [trackingSubject, setTrackingSubject] = useState('Payment Confirmed & Order Update');
const [trackingMessage, setTrackingMessage] = useState('Your payment has been confirmed! Your items are currently being processed and will be dispatched shortly. They are on the way.');
const [trackingItems, setTrackingItems] = useState<any[]>([]);
const [selectedUserCart, setSelectedUserCart] = useState<string | null>(null);

// Modals & Chatbot States
const [isCheckoutModalOpen, setIsCheckoutModalOpen] = useState(false);
const [isChatOpen, setIsChatOpen] = useState(false);
const [chatInput, setChatInput] = useState('');
const [currentTime, setCurrentTime] = useState<string>('');
const [chatMessages, setChatMessages] = useState<{role: 'user' | 'assistant', content: string}[]>([
  { role: 'assistant', content: 'Hi! I am Darling Chatbot 🤖. How can I help you with your shopping today?' }
]);

  const [broadcastSubject, setBroadcastSubject] = useState('');
  const [broadcastMessage, setBroadcastMessage] = useState('');
  const [broadcastStatus, setBroadcastStatus] = useState('');
const [tickerText, setTickerText] = useState('🔥 New Arrivals Weekly! • Free Delivery on Orders Above ₦50,000 • Quality Guaranteed • Shop Now!');
const [isEditingTicker, setIsEditingTicker] = useState(false);
const [tickerEditText, setTickerEditText] = useState('');

  // Billboard Ads State (Max 4 ads, auto-rotates every 1 minute, admin-only editable)
  const [billboardAds, setBillboardAds] = useState<{ id: string; image: string; title?: string; subtitle?: string }[]>([]);
  const [billboardRowId, setBillboardRowId] = useState<string | number | null>(null);
  const [billboardIndex, setBillboardIndex] = useState(0);
  const [isBillboardModalOpen, setIsBillboardModalOpen] = useState(false);
  const [newAdImage, setNewAdImage] = useState('');
  const [newAdTitle, setNewAdTitle] = useState('');
  const [newAdSubtitle, setNewAdSubtitle] = useState('');
  const [isSavingBillboard, setIsSavingBillboard] = useState(false);

  useEffect(() => {
    if (billboardAds.length <= 1) return;
    const timer = setInterval(() => {
      setBillboardIndex(prev => (prev + 1) % billboardAds.length);
    }, 60000);
    return () => clearInterval(timer);
  }, [billboardAds.length]);

  const [isDark, setIsDark] = useState(true);

  useEffect(() => {
    const savedTheme = localStorage.getItem('shop4everything_theme');
    if (savedTheme === 'light') {
      setIsDark(false);
    }
  }, []);

  useEffect(() => {
    const themeName = isDark ? 'dark' : 'light';
    document.documentElement.setAttribute('data-theme', themeName);
    localStorage.setItem('shop4everything_theme', themeName);
  }, [isDark]);
  const [deferredInstallPrompt, setDeferredInstallPrompt] = useState<BeforeInstallPromptEvent | null>(null);
  const [showInstallCard, setShowInstallCard] = useState(false);
  const [isInstalled, setIsInstalled] = useState(false);
  // Authentication State (Member Login vs Guest Registration)
  const [currentUser, setCurrentUser] = useState<User | null>(null);
  const [isLoginOpen, setIsLoginOpen] = useState(false);
  const [authMode, setAuthMode] = useState<'login' | 'register'>('login');
  const [authEmail, setAuthEmail] = useState('');
  const [authPassword, setAuthPassword] = useState('');
  const [rememberMe, setRememberMe] = useState(true);
  const [isAuthLoading, setIsAuthLoading] = useState(false);
  const [authFeedback, setAuthFeedback] = useState<{ type: 'error' | 'success'; message: string } | null>(null);

  // Modals for Upload / Edit & Multi-Image Color Variant Viewer
  const [isUploadOpen, setIsUploadOpen] = useState(false);
  const [isBulkOpen, setIsBulkOpen] = useState(false);
  const [bulkItems, setBulkItems] = useState<BulkPhotoItem[]>([]);
  const [bulkMarkupPercent, setBulkMarkupPercent] = useState(25);
  const [bulkGroupPrice, setBulkGroupPrice] = useState('');
  const [bulkStatus, setBulkStatus] = useState('');
  const [isBulkAiLoading, setIsBulkAiLoading] = useState(false);
  const [isBulkPublishing, setIsBulkPublishing] = useState(false);
  const [whatsappChatMap, setWhatsappChatMap] = useState<Record<string, { caption: string; price: string }>>({});
  const [editingProduct, setEditingProduct] = useState<Product | null>(null);
  const [viewingProductImages, setViewingProductImages] = useState<string[] | null>(null);

  const [compressionQuality, setCompressionQuality] = useState<number>(() => {
  if (typeof window !== 'undefined') {
    const saved = localStorage.getItem('shop4everything_compression_quality');
    if (saved) return parseFloat(saved);
  }
  return 0.7;
});

// Save quality choice whenever it changes so it never resets automatically
useEffect(() => {
  localStorage.setItem('shop4everything_compression_quality', compressionQuality.toString());
}, [compressionQuality]);
const [selectedVariantImage, setSelectedVariantImage] = useState<string | null>(null);

  // Founder Info (Static for now)
  const authorName = 'Darlingtina Jude';
  const authorBio = 'Welcome to SHOP4EVERYTHING! We bring you top-tier fashion wares, luxury shoes, handcrafted bags, household items, garden decor, and appliances delivered right to your doorstep.';
  const authorImage = '/darlingtina.jpg';

  // Forms & Multi-Image State Arrays
  const [newTitle, setNewTitle] = useState('');
  const [newCategory, setNewCategory] = useState('Fashion & Clothings');
  const [newPrice, setNewPrice] = useState('');
  const [newOriginalPrice, setNewOriginalPrice] = useState('');
  const [newTag, setNewTag] = useState('🟢 In Stock');
  const [newDesc, setNewDesc] = useState('');
  const [newImageFile, setNewImageFile] = useState<string>('');
  const [newImagesList, setNewImagesList] = useState<string[]>([]);

  const [editTitle, setEditTitle] = useState('');
  const [editCategory, setEditCategory] = useState('Fashion & Clothings');
  const [editPrice, setEditPrice] = useState('');
  const [editOriginalPrice, setEditOriginalPrice] = useState('');
  const [editTag, setEditTag] = useState('');
  const [editDesc, setEditDesc] = useState('');
  const [editImageFile, setEditImageFile] = useState<string>('');
  const [editImagesList, setEditImagesList] = useState<string[]>([]);

  // Live clock
useEffect(() => {
  const updateClock = () => {
    const now = new Date();
    const formatted = now.toLocaleString('en-NG', {
      weekday: 'short',
      year: 'numeric',
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: true,
      timeZone: 'Africa/Lagos'
    });
    setCurrentTime(formatted);
  };
  updateClock();
  const interval = setInterval(updateClock, 1000);
  return () => clearInterval(interval);
}, []);

const buildStoreContext = () => {
    const productLines = products.map((p, idx) => {
      const origText = p.originalPrice && p.originalPrice > p.price ? ` (was ${settings.currencySymbol}${p.originalPrice.toLocaleString()})` : '';
      const variants = p.images && p.images.length > 1 ? ` [${p.images.length} color variants]` : '';
      return `${idx + 1}. ${p.title} | Category: ${p.category} | Price: ${settings.currencySymbol}${p.price.toLocaleString()}${origText} | Status: ${p.tag}${variants} | Desc: ${p.description}`;
    }).join('\n');

    const broadcastText = activeBroadcast ? `Latest Broadcast: ${activeBroadcast.subject} — ${activeBroadcast.message}` : 'No active broadcast.';
    const adText = billboardAds.length > 0
      ? `Featured Billboard Ads: ${billboardAds.map(a => `${a.title || 'Promo'}${a.subtitle ? ` (${a.subtitle})` : ''}`).join('; ')}`
      : '';

    return `STORE INFO:
- Name: ${settings.storeName}
- Tagline: ${settings.storeTagline}
- Currency: ${settings.currencySymbol} (Nigerian Naira)
- Delivery Fee: ${settings.deliveryFee > 0 ? `${settings.currencySymbol}${settings.deliveryFee.toLocaleString()}` : 'Talk to Seller'}
- Primary WhatsApp: ${settings.primaryPhone}
- Backup Phone: ${settings.backupPhone}
- Support Email: ${settings.supportEmail}
- Categories: ${categories.filter(c => c !== 'All').join(', ')}
- Order Tracking Page: /track-order (enter email used at checkout)

PAYMENT ACCOUNTS:
- Option 1 (OPay): 6110935365 — DARLINGTINA Chiamaka JUDE
- Option 2 (GTBank): 0939827195 — Darlingtina Chiamaka Jude

STORE POLICIES:
- Payment Terms: Full payment to official bank accounts before dispatch.
- Returns: Accepted within 3 days of delivery only if item is defective or significantly different from description, in original unused condition.
- Dispatch: Within 24–48 hours after payment confirmation.

ANNOUNCEMENTS:
- ${broadcastText}
${adText ? `- ${adText}` : ''}

LIVE PRODUCT CATALOG (${products.length} items):
${productLines || 'No products loaded yet.'}`;
  };

const handleSendMessage = async () => {
    if (!chatInput.trim()) return;

    // Show the user's message immediately
    const newMessages: {role: 'user' | 'assistant', content: string}[] = [
      ...chatMessages, 
      { role: 'user', content: chatInput }
    ];
    setChatMessages(newMessages);
    setChatInput(''); // Clear the input box

    const storeContext = buildStoreContext();
    let succeeded = false;

    try {
      // Send the chat history + full live store context to our secure backend route
      const response = await fetch('/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ messages: newMessages, storeName: settings.storeName, storeContext })
      });

      if (response.ok) {
        const data = await response.json();
        if (data.reply) {
          setChatMessages([...newMessages, { role: 'assistant', content: data.reply }]);
          succeeded = true;
        }
      }
    } catch (err) {
      console.warn("Backend API Chat failed, trying client-side fallback...", err);
    }

    if (succeeded) return;

    // Client-side fallback direct Groq API to guarantee it NEVER fails
    try {
      const apiKey = process.env.NEXT_PUBLIC_GROQ_API_KEY || "";
      const systemPrompt = {
        role: 'system',
        content: `You are 'Darling Chatbot', the friendly, knowledgeable shopping assistant for '${settings.storeName}'. Keep your answers clear, helpful, and upbeat with emojis. Use ONLY the live store data below:\n\n${storeContext}`
      };

      const fallbackResponse = await fetch('https://api.groq.com/openai/v1/chat/completions', {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${apiKey}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          model: 'openai/gpt-oss-20b',
          messages: [systemPrompt, ...newMessages],
          max_tokens: 700
        })
      });

      if (fallbackResponse.ok) {
        const fallbackData = await fallbackResponse.json();
        if (fallbackData.choices?.[0]?.message?.content) {
          setChatMessages([...newMessages, { role: 'assistant', content: fallbackData.choices[0].message.content }]);
          succeeded = true;
        }
      }
    } catch (fallbackErr) {
      console.error("Client-side fallback failed too:", fallbackErr);
    }

    if (!succeeded) {
      setChatMessages([...newMessages, { role: 'assistant', content: "Network error. Can't reach the server right now 😵‍💫" }]);
    }
  };

// --- AUTOMATIC CONVERTER: BASE64 TO SUPABASE STORAGE CDN URLS ---
  const compressExistingProductsInSupabase = async () => {
    if (!confirm(`Are you sure you want to convert all existing database Base64 images to fast Supabase Storage URLs? This will make your site load instantly.`)) return;

    const { data: allProds, error: fetchErr } = await supabase.from('products').select('*');
    if (fetchErr || !allProds) {
      alert('Error fetching products for migration: ' + (fetchErr?.message || 'Unknown error'));
      return;
    }

    let updatedCount = 0;
    for (const prod of allProds) {
      let modified = false;
      let mainImgUrl = prod.image;
      let imagesList = prod.images ? [...prod.images] : [];

      // Convert main image if it's base64 (ensure we pass a clean name)
      if (mainImgUrl && mainImgUrl.startsWith('data:image')) {
        // Notice we changed 'migrated-id-main' to 'migrated-id-main-img'
        mainImgUrl = await uploadBase64ToStorage(mainImgUrl, `migrated-${prod.id}-main-img`);
        modified = true;
      }

      // Convert variant array images if they are base64
      if (imagesList.length > 0) {
        for (let i = 0; i < imagesList.length; i++) {
          if (imagesList[i] && imagesList[i].startsWith('data:image')) {
            imagesList[i] = await uploadBase64ToStorage(imagesList[i], `migrated-${prod.id}-${i}`);
            modified = true;
          }
        }
      }

      if (modified) {
        const { error: updateErr } = await supabase.from('products').update({
          image: mainImgUrl,
          images: imagesList
        }).eq('id', prod.id);

        if (!updateErr) updatedCount++;
      }
    }

    alert(`✅ Successfully converted ${updatedCount} products to fast CDN Storage URLs! Refreshing app...`);
    window.location.reload();
  };

  // --- CLOUD FETCHING & REAL-TIME AUTO-REFRESH SUBSCRIPTIONS ---
  useEffect(() => {
    const fetchGlobalData = async () => {
      const { data: prodData } = await supabase.from('products').select('*').order('id', { ascending: false });
      if (prodData) {
        setProducts(prodData as Product[]);
        localStorage.setItem('shop4everything_products_cache', JSON.stringify(prodData));
      }

      // Ensure hardcoded admins always exist in the database table
      for (const adminEmail of adminEmails) {
        const { data: foundAdmin } = await supabase.from('store_users').select('*').eq('email', adminEmail).maybeSingle();
        if (!foundAdmin) {
          await supabase.from('store_users').upsert([{
            email: adminEmail,
            role: 'admin',
            isEligibleToUpload: true
          }], { onConflict: 'email' });
        }
      }

    const { data: setData } = await supabase.from('store_settings').select('*').limit(1).single();
      if (setData) {
        setSettings(setData as StoreSettings);
        if (setData.ticker_text) {
          setTickerText(setData.ticker_text);
        }
      }

      const { data: bcData } = await supabase.from('broadcasts').select('*').order('created_at', { ascending: false });
      if (bcData && bcData.length > 0) {
        const billboardRow = bcData.find((b: any) => b.subject === '__BILLBOARD_ADS__');
        if (billboardRow) {
          setBillboardRowId(billboardRow.id);
          try {
            const parsed = JSON.parse(billboardRow.message);
            if (Array.isArray(parsed)) setBillboardAds(parsed.slice(0, 4));
          } catch {}
        }
        const normalBroadcasts = bcData.filter((b: any) => b.subject !== '__BILLBOARD_ADS__');
        if (normalBroadcasts.length > 0) {
          setBroadcasts(normalBroadcasts as BroadcastEntry[]);
          setActiveBroadcast(normalBroadcasts[0] as BroadcastEntry);
        }
      }
 
      const { data: usrData } = await supabase.from('store_users').select('*');
      if (usrData) setRegisteredUsers(usrData as User[]);

      const { data: ordData, error: ordError } = await supabase.from('orders').select('*').order('timestamp', { ascending: false });
      if (!ordError && ordData) setStoreOrders(ordData);

      const { data: revData } = await supabase.from('reviews').select('*');
      if (revData) {
        const grouped: any = {};
        revData.forEach((r: any) => {
          if (!grouped[r.product_id]) grouped[r.product_id] = [];
          grouped[r.product_id].push(r);
        });
        setReviews(grouped);
      }
    };

    fetchGlobalData();

    // Supabase Real-time Channel for Instant Auto-Refresh across all clients
    const channel = supabase
      .channel('schema-db-changes')
      .on('postgres_changes', { event: '*', schema: 'public' }, async (payload) => {
        await fetchGlobalData();

        if (payload.table === 'store_users' && payload.eventType === 'UPDATE') {
          const updatedEmail = payload.new.email;
          const localUser = localStorage.getItem('shop4everything_user');
          const sessionUser = sessionStorage.getItem('shop4everything_user');

          if (localUser) {
            try {
              const parsed = JSON.parse(localUser);
              if (parsed.email === updatedEmail) {
                const refreshedUser = {
                  ...parsed,
                  role: payload.new.role,
                  isEligibleToUpload: payload.new.isEligibleToUpload,
                };
                localStorage.setItem('shop4everything_user', JSON.stringify(refreshedUser));
                setCurrentUser(refreshedUser);
              }
            } catch (e) {}
          } else if (sessionUser) {
            try {
              const parsed = JSON.parse(sessionUser);
              if (parsed.email === updatedEmail) {
                const refreshedUser = {
                  ...parsed,
                  role: payload.new.role,
                  isEligibleToUpload: payload.new.isEligibleToUpload,
                };
                sessionStorage.setItem('shop4everything_user', JSON.stringify(refreshedUser));
                setCurrentUser(refreshedUser);
              }
            } catch (e) {}
          }
        }
      })
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // --- LOCAL CACHE, VERIFIED SUPABASE SESSION & PWA ---
  useEffect(() => {
    const cachedProds = localStorage.getItem('shop4everything_products_cache');
    if (cachedProds) {
      try {
        const parsed = JSON.parse(cachedProds);
        if (Array.isArray(parsed) && parsed.length > 0) {
          setProducts(prev => (prev.length === 0 ? parsed : prev));
        }
      } catch (e) {}
    }

    const savedCart = localStorage.getItem('shop4everything_cart');
    if (savedCart) {
      try { setCart(JSON.parse(savedCart)); } catch (e) {}
    }

    const syncVerifiedSession = async () => {
      const { data: { session } } = await supabase.auth.getSession();
      if (session?.user?.email) {
        const emailClean = session.user.email.toLowerCase();
        const isAdmin = adminEmails.includes(emailClean);
        const { data: existingUser } = await supabase
          .from('store_users')
          .select('*')
          .eq('email', emailClean)
          .maybeSingle();

        const verifiedUser: User = {
          email: emailClean,
          role: isAdmin ? 'admin' : ((existingUser as any)?.role || 'buyer'),
          isEligibleToUpload: isAdmin || Boolean((existingUser as any)?.isEligibleToUpload)
        };
        setCurrentUser(verifiedUser);
        if ((existingUser as any)?.wishlist) {
          setWishlist((existingUser as any).wishlist);
        }
        localStorage.setItem('shop4everything_user', JSON.stringify(verifiedUser));
      } else {
        // Clear stale cached user if there is no active Supabase Auth session (prevents RLS upload failures)
        localStorage.removeItem('shop4everything_user');
        sessionStorage.removeItem('shop4everything_user');
        setCurrentUser(null);
      }
    };

    syncVerifiedSession();

    const { data: authListener } = supabase.auth.onAuthStateChange((_event, session) => {
      if (!session?.user?.email) {
        localStorage.removeItem('shop4everything_user');
        sessionStorage.removeItem('shop4everything_user');
        setCurrentUser(null);
      }
    });

    const isStandalone = window.matchMedia('(display-mode: standalone)').matches || 
                         Boolean((window.navigator as Navigator & { standalone?: boolean }).standalone);
                         
    if (isStandalone) {
      setIsInstalled(true);
      setShowInstallCard(false);
    } else {
      const dismissed = localStorage.getItem('shop4everything_install_dismissed');
      if (dismissed) {
        setShowInstallCard(false);
      }
    }

    return () => {
      authListener?.subscription?.unsubscribe();
    };
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined') return;

    const onBeforeInstallPrompt = (event: Event) => {
      event.preventDefault();
      setDeferredInstallPrompt(event as BeforeInstallPromptEvent);
      if (!isInstalled && !localStorage.getItem('shop4everything_install_dismissed')) {
        setShowInstallCard(true);
      }
    };

    window.addEventListener('beforeinstallprompt', onBeforeInstallPrompt);

    return () => {
      window.removeEventListener('beforeinstallprompt', onBeforeInstallPrompt);
    };
  }, [isInstalled]);

    useEffect(() => {
    // 1. Save locally for the user
    localStorage.setItem('shop4everything_cart', JSON.stringify(cart));
    
    // 2. Sync live cart to the cloud for admins to monitor accurately
    if (currentUser && currentUser.email) {
      supabase.from('store_users')
        .update({ current_cart: cart })
        .eq('email', currentUser.email)
        .then(() => {
          setRegisteredUsers(prev =>
            prev.map(u => u.email === currentUser.email ? { ...u, current_cart: cart } : u)
          );
        });
    }
  }, [cart, currentUser]);

  // Auto-refresh Live User Carts every 10s while admin is viewing them
  useEffect(() => {
    if (!isDashboardOpen || dashboardSection !== 'user_carts' || currentUser?.role !== 'admin') return;
    const refreshUsers = async () => {
      const { data } = await supabase.from('store_users').select('*');
      if (data) setRegisteredUsers(data as User[]);
    };
    refreshUsers();
    const interval = setInterval(refreshUsers, 10000);
    return () => clearInterval(interval);
  }, [isDashboardOpen, dashboardSection, currentUser]);

// --- MOBILE HARDWARE BACK BUTTON INTERCEPTOR ---
  const anyModalOpen = isCartOpen || isDashboardOpen || isCheckoutModalOpen || isChatOpen || isUploadOpen || !!editingProduct || !!viewingProductImages || isLoginOpen;

  useEffect(() => {
    const handlePopState = () => {
      // User pressed the hardware back button. Close all active overlays.
      setIsCartOpen(false);
      setIsDashboardOpen(false);
      setIsCheckoutModalOpen(false);
      setIsChatOpen(false);
      setIsUploadOpen(false);
      setEditingProduct(null);
      setViewingProductImages(null);
      setIsLoginOpen(false);
    };

    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, []);

  useEffect(() => {
    if (anyModalOpen) {
      // When a modal opens, push a dummy state to the browser history
      window.history.pushState({ popupOpen: true }, '');
    } else {
      // If the modal was closed manually via an "X" button, clean up the history silently
      if (window.history.state && window.history.state.popupOpen) {
        window.history.back();
      }
    }
  }, [anyModalOpen]);

  // --- PWA INSTALL HANDLER ---
  const handleInstallClick = async () => {
    if (!deferredInstallPrompt) {
      setShowInstallCard(false);
      localStorage.setItem('shop4everything_install_dismissed', 'true');
      return;
    }

    try {
      await deferredInstallPrompt.prompt();
      const choiceResult = await deferredInstallPrompt.userChoice;
      
      if (choiceResult.outcome === 'accepted') {
        setIsInstalled(true);
      }
      
      setDeferredInstallPrompt(null);
      setShowInstallCard(false);
      localStorage.setItem('shop4everything_install_dismissed', 'true');
    } catch (error) {
      console.log('Install prompt error', error);
      setShowInstallCard(false);
      localStorage.setItem('shop4everything_install_dismissed', 'true');
    }
  };

  // --- AUTHENTICATION: FAST, SMOOTH SUPABASE AUTH & NON-BLOCKING WELCOME EMAIL ---
  const handleAuthSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isAuthLoading) return;
    setAuthFeedback(null);

    if (!authEmail.trim() || !authPassword) {
      setAuthFeedback({ type: 'error', message: 'Please enter both email and password.' });
      return;
    }

    const emailClean = authEmail.trim().toLowerCase();
    const isAdmin = adminEmails.includes(emailClean);
    setIsAuthLoading(true);

    try {
      let loggedUser: User;

      if (authMode === 'register') {
        const { data: authData, error: authError } = await supabase.auth.signUp({
          email: emailClean,
          password: authPassword,
        });

        if (authError) {
          setAuthFeedback({ type: 'error', message: authError.message });
          return;
        }

        const { data: existingUser } = await supabase
          .from('store_users')
          .select('*')
          .eq('email', emailClean)
          .maybeSingle();

        if (existingUser) {
          loggedUser = existingUser as User;
        } else {
          loggedUser = {
            email: emailClean,
            role: isAdmin ? 'admin' : 'buyer',
            isEligibleToUpload: isAdmin
          };
          const { error: insertError } = await supabase
            .from('store_users')
            .upsert([loggedUser], { onConflict: 'email' });
          if (insertError) {
            setAuthFeedback({ type: 'error', message: 'Profile error: ' + insertError.message });
            return;
          }
          setRegisteredUsers(prev => (prev.some(u => u.email === emailClean) ? prev : [...prev, loggedUser]));
        }

        // Send welcome email in background so registration finishes instantaneously
        fetch('/api/send-email', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            to: emailClean,
            subject: `🎉 Welcome to ${settings.storeName}!`,
            message: `Hello there,\n\nYour account has been successfully created. You now have full access to browse, save your cart, and stay updated with our latest collections.\n\nThank you for joining us!`,
            type: 'welcome',
            storeName: settings.storeName
          })
        }).catch(() => {});

        // If Supabase returned an active session, sign in immediately without extra steps
        if (authData?.session) {
          setCurrentUser(loggedUser);
          if (rememberMe) {
            localStorage.setItem('shop4everything_user', JSON.stringify(loggedUser));
          } else {
            sessionStorage.setItem('shop4everything_user', JSON.stringify(loggedUser));
          }
          setIsLoginOpen(false);
          setAuthEmail('');
          setAuthPassword('');
          setAuthFeedback(null);
          return;
        }

        setAuthFeedback({
          type: 'success',
          message: `Account created! Check ${emailClean} to verify, or sign in below.`
        });
        setAuthMode('login');
        return;
      } else {
        const { error: authError } = await supabase.auth.signInWithPassword({
          email: emailClean,
          password: authPassword,
        });

        if (authError) {
          setAuthFeedback({ type: 'error', message: authError.message });
          return;
        }

        const { data: existingUser } = await supabase
          .from('store_users')
          .select('*')
          .eq('email', emailClean)
          .maybeSingle();

        loggedUser = (existingUser as User) || {
          email: emailClean,
          role: isAdmin ? 'admin' : 'buyer',
          isEligibleToUpload: isAdmin
        };

        if (!existingUser) {
          supabase.from('store_users').upsert([loggedUser], { onConflict: 'email' }).then();
        } else if (isAdmin && loggedUser.role !== 'admin') {
          loggedUser = { ...loggedUser, role: 'admin', isEligibleToUpload: true };
          supabase.from('store_users').update({ role: 'admin', isEligibleToUpload: true }).eq('email', emailClean).then();
        }

        if ((existingUser as any)?.wishlist) {
          setWishlist((existingUser as any).wishlist);
        }

        setCurrentUser(loggedUser);
        if (rememberMe) {
          localStorage.setItem('shop4everything_user', JSON.stringify(loggedUser));
        } else {
          sessionStorage.setItem('shop4everything_user', JSON.stringify(loggedUser));
        }

        setIsLoginOpen(false);
        setAuthEmail('');
        setAuthPassword('');
        setAuthFeedback(null);
      }
    } finally {
      setIsAuthLoading(false);
    }
  };

  const handleLogout = async () => {
    await supabase.auth.signOut();
    setCurrentUser(null);
    localStorage.removeItem('shop4everything_user');
    sessionStorage.removeItem('shop4everything_user');
    alert('Logged out successfully.');
  };

  // --- PASSWORD RESET HANDLER ---
  const handlePasswordReset = async () => {
    if (!authEmail) {
      alert('Please enter your email address in the field above first.');
      return;
    }

    const { error } = await supabase.auth.resetPasswordForEmail(authEmail.trim().toLowerCase(), {
      redirectTo: 'https://shop-4-everything.vercel.app',
    });

    if (error) {
      alert('Error: ' + error.message);
    } else {
      alert('Password reset link sent! Check your email inbox.');
    }
  };

  // --- SELLER / UPLOAD PRIVILEGE MANAGER ---
  const toggleUserEligibility = async (email: string, currentStatus: boolean) => {
    if (!currentUser || currentUser.role !== 'admin') return;
    
    const newStatus = !currentStatus;
    const newRole = newStatus ? 'seller' : 'buyer';

    const { error } = await supabase
      .from('store_users')
      .update({ isEligibleToUpload: newStatus, role: newRole })
      .eq('email', email);

    if (!error) {
      setRegisteredUsers(prev => prev.map(u => u.email === email ? { ...u, isEligibleToUpload: newStatus, role: newRole } : u));
      
      if (currentUser.email === email) {
        const updatedUser = { ...currentUser, isEligibleToUpload: newStatus, role: newRole };
        setCurrentUser(updatedUser);
        localStorage.setItem('shop4everything_user', JSON.stringify(updatedUser));
      }
      alert(`Successfully updated permissions for ${email}`);
    } else {
      alert("Error updating user role: " + error.message);
    }
  };

  // --- MULTI-IMAGE & FILE HANDLERS ---
  const handleMultipleFilesChange = async (e: ChangeEvent<HTMLInputElement>, setTargetImages: React.Dispatch<React.SetStateAction<string[]>>) => {
    const files = e.target.files;
    if (!files) return;
    
    const compressedPromises: Promise<string>[] = [];
    for (let i = 0; i < files.length; i++) {
      compressedPromises.push(compressImageFile(files[i], compressionQuality));
    }

    try {
      const processedImages = await Promise.all(compressedPromises);
      setTargetImages(prev => [...prev, ...processedImages]);
    } catch (err) {
      console.error('Image compression failed', err);
      alert('Error compressing images. Please try different files.');
    }
  };

  // Verify active Supabase Auth session before any admin/upload database write
  const ensureAuthenticatedSession = async (): Promise<boolean> => {
    const { data: { session } } = await supabase.auth.getSession();
    if (session?.user?.email) return true;

    const { data: refreshed } = await supabase.auth.refreshSession();
    if (refreshed?.session?.user?.email) return true;

    setAuthFeedback({
      type: 'error',
      message: 'Your login session expired or is not verified with the database. Please sign in again to upload.'
    });
    setAuthMode('login');
    setIsLoginOpen(true);
    alert('Your admin session expired. Please sign in again with your email and password to upload.');
    return false;
  };

  const handleAddNewProduct = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!(await ensureAuthenticatedSession())) return;

    const parsedPrice = Number(newPrice);
    const parsedOriginalPrice = Number(newOriginalPrice);

    if (!newTitle.trim() || !Number.isFinite(parsedPrice) || parsedPrice <= 0) {
      alert('Please enter a valid title and price.'); return;
    }

    // Upload images to Supabase Storage bucket first to get small CDN URLs
    const rawList = newImagesList.length > 0 ? newImagesList : (newImageFile ? [newImageFile] : []);
    const uploadedUrls: string[] = [];

    for (let i = 0; i < rawList.length; i++) {
      const url = await uploadBase64ToStorage(rawList[i], `prod-${Date.now()}-${i}`);
      uploadedUrls.push(url);
    }

    const primaryImg = uploadedUrls[0] || 'https://images.unsplash.com/photo-1523275335684-37898b6baf30?w=600&auto=format&fit=crop&q=80';
    const allImages = uploadedUrls.length > 0 ? uploadedUrls : [primaryImg];
    const newItem = {
      title: newTitle.trim(),
      category: newCategory,
      price: parsedPrice,
      originalPrice: parsedOriginalPrice > 0 ? parsedOriginalPrice : null,
      image: primaryImg,
      images: allImages,
      tag: newTag || '🟢 In Stock',
      description: newDesc.trim() || 'High quality item.',
      addedBy: currentUser?.email || null
    };

    const { data, error } = await supabase.from('products').insert([newItem]).select();
    if (error) {
      if (error.message.toLowerCase().includes('row-level security')) {
        alert('Upload blocked by database security: Please log out and log back in with your admin email & password.');
      } else {
        alert('Upload error: ' + error.message);
      }
      return;
    }

    if (data) setProducts(prev => [data[0] as Product, ...prev]);

    setNewTitle(''); setNewPrice(''); setNewOriginalPrice(''); setNewImageFile(''); setNewImagesList([]); setNewDesc('');
    setIsUploadOpen(false);
    alert('✅ Item uploaded!');
  };

  const startEditingProduct = (product: Product) => {
    setEditingProduct(product);
    setEditTitle(product.title); setEditCategory(product.category);
    setEditPrice(product.price.toString()); setEditOriginalPrice(product.originalPrice ? product.originalPrice.toString() : '');
    setEditTag(product.tag); setEditDesc(product.description); setEditImageFile(product.image);
    setEditImagesList(product.images || [product.image]);
  };

 const handleSaveEditProduct = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingProduct) return;
    if (!(await ensureAuthenticatedSession())) return;

    const rawList = editImagesList.length > 0 ? editImagesList : [editImageFile || editingProduct.image];
    const uploadedUrls: string[] = [];
    for (let i = 0; i < rawList.length; i++) {
      const url = await uploadBase64ToStorage(rawList[i], `edit-${editingProduct.id}-${Date.now()}-${i}`);
      uploadedUrls.push(url);
    }

    const primaryImg = uploadedUrls[0] || editingProduct.image;
    const allImages = uploadedUrls.length > 0 ? uploadedUrls : [primaryImg];

    const updatedItem = {
      title: editTitle,
      category: editCategory,
      price: parseFloat(editPrice),
      originalPrice: parseFloat(editOriginalPrice) || null,
      tag: editTag,
      description: editDesc,
      image: primaryImg,
      images: allImages
    };

    const { error } = await supabase.from('products').update(updatedItem).eq('id', editingProduct.id);
    if (error) { alert('Update error: ' + error.message); return; }

    setProducts(prev => prev.map(p => p.id === editingProduct.id ? { ...p, ...updatedItem, originalPrice: updatedItem.originalPrice || undefined } : p));
    setEditingProduct(null);
    alert('✨ Item updated globally!');
  }; 

  const handleDeleteProduct = async (productId: number) => {
    if (confirm('Are you sure you want to completely delete this item?')) {
      if (!(await ensureAuthenticatedSession())) return;
      const { error } = await supabase.from('products').delete().eq('id', productId);
      if (error) {
        alert('Delete error: ' + error.message);
        return;
      }
      setProducts(prev => prev.filter(p => p.id !== productId));
      setCart(prev => prev.filter(i => i.product.id !== productId));
    }
  };

  // --- SMART AI BULK & WHATSAPP UPLOADER HANDLERS ---
  const handleWhatsAppChatUpload = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const text = await file.text();
    const lines = text.split(/\r?\n/);
    const map: Record<string, { caption: string; price: string }> = {};
    let lastCaption = '';
    for (const line of lines) {
      const mediaMatch = line.match(/([A-Za-z0-9_-]+\.(?:jpg|jpeg|png|webp))/i);
      const cleanLine = line.replace(/^\d{1,2}\/\d{1,2}\/\d{2,4},?\s+\d{1,2}:\d{2}(?:\s?[AP]M)?\s*-\s*[^:]+:\s*/i, '').trim();
      if (mediaMatch) {
        const fname = mediaMatch[1].toLowerCase();
        const combined = `${lastCaption} ${cleanLine.replace(mediaMatch[1], '').replace(/\(file attached\)/i, '')}`.trim();
        map[fname] = {
          caption: combined,
          price: extractPriceFromText(combined)
        };
        lastCaption = '';
      } else if (cleanLine && !cleanLine.includes('<Media omitted>')) {
        lastCaption = cleanLine;
      }
    }
    setWhatsappChatMap(map);
    setBulkItems(prev => prev.map(item => {
      const hit = map[item.filename.toLowerCase()];
      if (!hit) return item;
      const calcOrig = hit.price ? String(Math.ceil((Number(hit.price) * (1 + bulkMarkupPercent / 100)) / 500) * 500) : item.originalPrice;
      return {
        ...item,
        caption: hit.caption || item.caption,
        title: hit.caption ? hit.caption.slice(0, 48) : item.title,
        price: hit.price || item.price,
        originalPrice: calcOrig
      };
    }));
    setBulkStatus(`✅ Loaded WhatsApp chat (${Object.keys(map).length} media captions matched).`);
  };

  const handleBulkFilesSelect = async (e: ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (!files || files.length === 0) return;
    setBulkStatus(`⏳ Processing ${files.length} images...`);
    const created: BulkPhotoItem[] = [];
    for (let i = 0; i < files.length; i++) {
      const file = files[i];
      try {
        const dataUrl = await compressImageFile(file, compressionQuality);
        const { shapeHash, colorLabel } = await analyzeImageForGrouping(dataUrl);
        const waHit = whatsappChatMap[file.name.toLowerCase()];
        const rawName = file.name.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ');
        const priceVal = waHit?.price || extractPriceFromText(rawName);
        const origVal = priceVal ? String(Math.ceil((Number(priceVal) * (1 + bulkMarkupPercent / 100)) / 500) * 500) : '';
        created.push({
          id: `bulk-${Date.now()}-${i}`,
          filename: file.name,
          dataUrl,
          selected: true,
          groupId: `grp-${Date.now()}-${i}`,
          colorLabel,
          shapeHash,
          title: waHit?.caption ? waHit.caption.slice(0, 48) : rawName,
          category: 'Fashion & Clothings',
          price: priceVal,
          originalPrice: origVal,
          description: 'Premium quality item.',
          caption: waHit?.caption || ''
        });
      } catch {}
    }
    setBulkItems(prev => [...prev, ...created]);
    setBulkStatus(`✅ Loaded ${created.length} photos. Mark items or click "AI Sort & Group Similar".`);
  };

  const handleAutoGroupSimilarByColor = () => {
    if (bulkItems.length === 0) return;
    const clusters: BulkPhotoItem[][] = [];
    for (const item of bulkItems) {
      let placed = false;
      for (const cluster of clusters) {
        if (shapeDistance(item.shapeHash, cluster[0].shapeHash) < 0.65) {
          cluster.push(item);
          placed = true;
          break;
        }
      }
      if (!placed) clusters.push([item]);
    }
    const updated: BulkPhotoItem[] = [];
    clusters.forEach((cluster, cIdx) => {
      const gid = `ai-group-${cIdx + 1}`;
      const sharedPrice = cluster.find(c => c.price)?.price || '';
      const sharedOrig = cluster.find(c => c.originalPrice)?.originalPrice || '';
      const sharedTitle = cluster[0].title;
      cluster.forEach(item => {
        updated.push({
          ...item,
          groupId: gid,
          title: sharedTitle,
          price: item.price || sharedPrice,
          originalPrice: item.originalPrice || sharedOrig
        });
      });
    });
    setBulkItems(updated);
    setBulkStatus(`🧠 AI grouped ${updated.length} photos into ${clusters.length} product groups by shape & color variants!`);
  };

  const handleGroupMarkedTogether = () => {
    const marked = bulkItems.filter(i => i.selected);
    if (marked.length < 2) {
      alert('Mark at least 2 photos to group them as color variants of the same item.');
      return;
    }
    const newGid = `manual-grp-${Date.now()}`;
    const baseTitle = marked[0].title;
    const basePrice = marked.find(m => m.price)?.price || '';
    const baseOrig = marked.find(m => m.originalPrice)?.originalPrice || '';
    setBulkItems(prev =>
      prev.map(i =>
        i.selected
          ? { ...i, groupId: newGid, title: baseTitle, price: i.price || basePrice, originalPrice: i.originalPrice || baseOrig }
          : i
      )
    );
    setBulkStatus(`🎨 Grouped ${marked.length} marked photos as color variants!`);
  };

  const handleSeparateMarked = () => {
    setBulkItems(prev =>
      prev.map((i, idx) => (i.selected ? { ...i, groupId: `sep-${Date.now()}-${idx}` } : i))
    );
    setBulkStatus('✂️ Separated marked photos into individual items.');
  };

  const handleApplyGroupPriceToMarked = () => {
    const clean = bulkGroupPrice.replace(/[^\d.]/g, '');
    if (!clean || Number(clean) <= 0) {
      alert('Enter a valid Naira price first.');
      return;
    }
    const priceNum = Number(clean);
    const fakeOrig = String(Math.ceil((priceNum * (1 + bulkMarkupPercent / 100)) / 500) * 500);
    setBulkItems(prev =>
      prev.map(i => (i.selected ? { ...i, price: String(priceNum), originalPrice: fakeOrig } : i))
    );
    setBulkStatus(`💰 Applied ₦${priceNum.toLocaleString()} (with cancelled ₦${Number(fakeOrig).toLocaleString()}) to all marked items!`);
  };

  const handleSmartAiFixMarked = async () => {
    const marked = bulkItems.filter(i => i.selected);
    if (marked.length === 0) {
      alert('Please mark at least one item first.');
      return;
    }
    setIsBulkAiLoading(true);
    setBulkStatus('🤖 Smart AI is fixing titles, categories, and Naira prices...');
    try {
      const groupedMap: Record<string, BulkPhotoItem[]> = {};
      marked.forEach(item => {
        if (!groupedMap[item.groupId]) groupedMap[item.groupId] = [];
        groupedMap[item.groupId].push(item);
      });
      const groupsPayload = Object.entries(groupedMap).map(([groupId, items]) => ({
        groupId,
        title: items[0].title,
        caption: items.map(i => i.caption).filter(Boolean).join(' '),
        imageCount: items.length,
        price: Number(items.find(i => Number(i.price) > 0)?.price || 0),
        category: items[0].category
      }));

      const res = await fetch('/api/ai-catalog', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ groups: groupsPayload, markupPercent: bulkMarkupPercent })
      });
      const data = await res.json();
      if (res.ok && Array.isArray(data.items)) {
        const aiByGroup: Record<string, any> = {};
        data.items.forEach((aiItem: any) => {
          aiByGroup[aiItem.groupId] = aiItem;
        });
        setBulkItems(prev =>
          prev.map(item => {
            const fixed = aiByGroup[item.groupId];
            if (!item.selected || !fixed) return item;
            return {
              ...item,
              title: fixed.title || item.title,
              category: fixed.category || item.category,
              price: String(fixed.price || item.price),
              originalPrice: String(fixed.originalPrice || item.originalPrice),
              description: fixed.description || item.description
            };
          })
        );
        setBulkStatus(`✨ Smart AI fixed ${data.items.length} marked product groups with cancelled higher prices!`);
      } else {
        setBulkStatus('⚠️ AI fix returned an error; you can still edit prices manually.');
      }
    } catch {
      setBulkStatus('⚠️ Network issue contacting AI; applied local formatting.');
    } finally {
      setIsBulkAiLoading(false);
    }
  };

  const handlePublishBulkItems = async () => {
    const marked = bulkItems.filter(i => i.selected);
    if (marked.length === 0) {
      alert('Mark at least one item to upload.');
      return;
    }
    const groupedMap: Record<string, BulkPhotoItem[]> = {};
    marked.forEach(item => {
      if (!groupedMap[item.groupId]) groupedMap[item.groupId] = [];
      groupedMap[item.groupId].push(item);
    });

    const groups = Object.values(groupedMap);
    const missingPrice = groups.find(g => !Number(g[0].price) || Number(g[0].price) <= 0);
    if (missingPrice) {
      alert(`Please set a Naira price for "${missingPrice[0].title}" (or click Smart AI Fix Prices).`);
      return;
    }

    if (!(await ensureAuthenticatedSession())) return;

    setIsBulkPublishing(true);
    setBulkStatus(`🚀 Uploading ${groups.length} grouped products to store...`);
    try {
      const rowsToInsert: any[] = [];
      for (let gIdx = 0; gIdx < groups.length; gIdx++) {
        const grp = groups[gIdx];
        const uploadedUrls: string[] = [];
        for (let i = 0; i < grp.length; i++) {
          const url = await uploadBase64ToStorage(grp[i].dataUrl, `bulk-${Date.now()}-${gIdx}-${i}`);
          uploadedUrls.push(url);
        }
        const realPrice = Number(grp[0].price);
        const origPrice = Number(grp[0].originalPrice) > realPrice ? Number(grp[0].originalPrice) : null;
        rowsToInsert.push({
          title: grp[0].title.trim() || 'New Arrival',
          category: grp[0].category || 'Fashion & Clothings',
          price: realPrice,
          originalPrice: origPrice,
          image: uploadedUrls[0],
          images: uploadedUrls,
          tag: '🟢 In Stock',
          description: grp[0].description || 'High quality item.',
          addedBy: currentUser?.email || null
        });
      }

      const { data, error } = await supabase.from('products').insert(rowsToInsert).select();
      if (error) {
        if (error.message.toLowerCase().includes('row-level security')) {
          alert('Bulk upload blocked by database security: Please log out and sign back in with your admin email & password, or ensure Supabase RLS allows both admin emails.');
        } else {
          alert('Bulk upload error: ' + error.message);
        }
        return;
      }
      if (data) {
        setProducts(prev => [...(data as Product[]), ...prev]);
      }
      setBulkItems(prev => prev.filter(i => !i.selected));
      setBulkStatus('');
      setIsBulkOpen(false);
      alert(`🎉 Successfully uploaded ${rowsToInsert.length} products (with color variants & cancelled higher prices)!`);
    } finally {
      setIsBulkPublishing(false);
    }
  };

  // --- CART ---
  const addToCart = (product: Product, customImage?: string, colorIndex?: number) => {
    const targetImage = customImage || product.image;
    const targetIndex = colorIndex !== undefined ? colorIndex : 1;

    setCart(prev => {
      const existing = prev.find(
        item => !item.isPaid && item.product.id === product.id && item.selectedColorImage === targetImage
      );
      if (existing) {
        return prev.map(item =>
          (!item.isPaid && item.product.id === product.id && item.selectedColorImage === targetImage)
            ? { ...item, quantity: item.quantity + 1, addedAt: new Date().toISOString() }
            : item
        );
      }
      return [...prev, {
        product,
        quantity: 1,
        selectedColorImage: targetImage,
        selectedColorIndex: targetIndex,
        addedAt: new Date().toISOString(),
        isPaid: false
      }];
    });
    setIsCartOpen(true);
  };

  const updateQuantity = (productId: number, delta: number, isPaidItem: boolean = false) => {
    setCart(prev =>
      prev
        .map(item =>
          (item.product.id === productId && Boolean(item.isPaid) === isPaidItem)
            ? { ...item, quantity: item.quantity + delta }
            : item
        )
        .filter(i => i && i.quantity > 0) as CartItem[]
    );
  };

  const removeFromCart = (productId: number, isPaidItem: boolean = false) =>
    setCart(prev => prev.filter(item => !(item.product.id === productId && Boolean(item.isPaid) === isPaidItem)));

  const unpaidCart = cart.filter(item => !item.isPaid);
  const totalCartCount = unpaidCart.reduce((sum, item) => sum + item.quantity, 0);
  const cartSubtotal = unpaidCart.reduce((sum, item) => sum + item.product.price * item.quantity, 0);
  const grandTotal = cartSubtotal > 0 ? cartSubtotal + settings.deliveryFee : 0;

  const generateWhatsAppLink = (phoneNumber: string) => {
    if (unpaidCart.length === 0) return '#';
    let text = `🛍️ *NEW ORDER FROM ${settings.storeName}*\n------------------------------------\n`;
    unpaidCart.forEach((item, index) => {
      const colorLabel = item.selectedColorIndex ? ` [Color: Image ${item.selectedColorIndex}]` : '';
      text += `${index + 1}. *${item.product.title}*${colorLabel}\n   • Qty: ${item.quantity}\n   • Price: ${settings.currencySymbol}${(item.product.price * item.quantity).toLocaleString()}\n`;
    });
    const deliveryText = settings.deliveryFee > 0 ? `${settings.currencySymbol}${settings.deliveryFee.toLocaleString()}` : 'Talk to Seller';
    text += `------------------------------------\n🚚 Delivery Fee: ${deliveryText}\n💰 *GRAND TOTAL: ${settings.currencySymbol}${grandTotal.toLocaleString()}*\n\nPlease confirm availability!`;
    return `https://wa.me/${phoneNumber}?text=${encodeURIComponent(text)}`;
  };

  // --- ADMIN SETTINGS & AUTOMATED BROADCAST ACTIONS ---
 const openTrackingEmailModal = (email: string, items: any[]) => {
    setTrackingEmail(email);
    setTrackingItems(items);
    setIsTrackingModalOpen(true);
  };

 const handleDispatchTrackingEmail = async () => {
  if (!trackingEmail || !trackingMessage) return;

  // Build an HTML list of items with images
  const itemsHtml = trackingItems.map(item => {
    const imageUrl = item.image || item.selectedColorImage || item.product?.image || '';
    const title = item.title || item.product?.title || 'Item';
    return `
      <tr>
        <td style="padding: 8px; vertical-align: top;">
          <img src="${imageUrl}" alt="${title}" style="width: 50px; height: 50px; object-fit: cover; border-radius: 6px;" />
        </td>
        <td style="padding: 8px; color: #f8fafc; font-size: 14px;">
          ${title} (Qty: ${item.quantity})
        </td>
      </tr>
    `;
  }).join('');

  const fullHtml = `
    <div style="background-color: #0d0814; color: #f8fafc; font-family: sans-serif; padding: 20px;">
      <h2 style="color: #581c87;">${trackingSubject}</h2>
      <p>${trackingMessage.replace(/\n/g, '<br/>')}</p>
      <table style="width: 100%; margin-top: 20px; border-collapse: collapse;">
        ${itemsHtml}
      </table>
      <p style="margin-top: 20px;">Thank you for shopping with ${settings.storeName}!</p>
    </div>
  `;

  try {
    const response = await fetch('/api/send-email', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        to: trackingEmail,
        subject: trackingSubject,
        message: fullHtml,          // now passing HTML
        type: 'tracking',           // differentiate from broadcast if needed
        storeName: settings.storeName
      })
    });

    const data = await response.json();
    if (data.success) {
      alert(`✅ Tracking email successfully dispatched to ${trackingEmail}!`);
      setIsTrackingModalOpen(false);
    } else {
      alert(`❌ Failed to send email: ${data.error || 'Unknown error'}`);
    }
  } catch (err: any) {
    alert(`❌ Network error: ${err.message}`);
  }
};

  const handleSaveSettings = async () => {
    if (!(await ensureAuthenticatedSession())) return;
    if (!settings.id) {
      const { data, error } = await supabase.from('store_settings').insert([settings]).select().single();
      if (error) { alert('Settings error: ' + error.message); return; }
      if (data) setSettings(data as StoreSettings);
    } else {
      const { error } = await supabase.from('store_settings').update(settings).eq('id', settings.id);
      if (error) { alert('Settings error: ' + error.message); return; }
    }
    setBroadcastStatus('Global settings saved successfully!');
    setTimeout(() => setBroadcastStatus(''), 3000);
  };

  // --- ADMIN BILLBOARD ADS HANDLERS (MAX 4) ---
  const persistBillboardAds = async (updatedAds: { id: string; image: string; title?: string; subtitle?: string }[]) => {
    if (!(await ensureAuthenticatedSession())) {
      throw new Error('Admin login session expired. Please sign in again.');
    }
    const payload = {
      subject: '__BILLBOARD_ADS__',
      message: JSON.stringify(updatedAds.slice(0, 4)),
      sentBy: currentUser?.email || 'admin'
    };
    if (billboardRowId) {
      const { error } = await supabase.from('broadcasts').update(payload).eq('id', billboardRowId);
      if (error) throw error;
    } else {
      const { data, error } = await supabase.from('broadcasts').insert([payload]).select().single();
      if (error) throw error;
      if (data) setBillboardRowId(data.id);
    }
    setBillboardAds(updatedAds.slice(0, 4));
    setBillboardIndex(0);
  };

  const handleAddBillboardAd = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!currentUser || currentUser.role !== 'admin') return;
    if (billboardAds.length >= 4) {
      alert('Maximum of 4 billboard ads allowed. Delete one first.');
      return;
    }
    if (!newAdImage) {
      alert('Please upload an ad image file.');
      return;
    }
    setIsSavingBillboard(true);
    try {
      const uploadedUrl = await uploadBase64ToStorage(newAdImage, `billboard-${Date.now()}`);
      const newAd = {
        id: `ad-${Date.now()}`,
        image: uploadedUrl,
        title: newAdTitle.trim(),
        subtitle: newAdSubtitle.trim()
      };
      await persistBillboardAds([...billboardAds, newAd]);
      setNewAdImage('');
      setNewAdTitle('');
      setNewAdSubtitle('');
    } catch (err: any) {
      alert('Failed to save billboard ad: ' + (err?.message || 'Unknown error'));
    } finally {
      setIsSavingBillboard(false);
    }
  };

  const handleDeleteBillboardAd = async (adId: string) => {
    if (!currentUser || currentUser.role !== 'admin') return;
    setIsSavingBillboard(true);
    try {
      const filtered = billboardAds.filter(ad => ad.id !== adId);
      await persistBillboardAds(filtered);
    } catch (err: any) {
      alert('Failed to delete ad: ' + (err?.message || 'Unknown error'));
    } finally {
      setIsSavingBillboard(false);
    }
  };

  const handleSendBroadcast = async () => {
    if (!broadcastSubject.trim() || !broadcastMessage.trim()) {
      alert('Please enter a subject and message.');
      return;
    }

    const entry = {
      subject: broadcastSubject,
      message: broadcastMessage,
      sentBy: currentUser?.email || 'admin'
    };

    const { data, error } = await supabase.from('broadcasts').insert([entry]).select();
    if (error) {
      alert('Broadcast error: ' + error.message);
      return;
    }

    if (data) {
      setBroadcasts(prev => [data[0] as BroadcastEntry, ...prev]);
      setActiveBroadcast(data[0] as BroadcastEntry);
    }

    const allEmails = registeredUsers.map(u => u.email);
    setBroadcastStatus('Sending secure emails to all users...');
    
    try {
      await fetch('/api/send-email', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          to: allEmails,
          subject: `📢 ${broadcastSubject}`,
          message: broadcastMessage,
          type: 'broadcast',
          storeName: settings.storeName
        })
      });
      setBroadcastStatus(`✅ Broadcast banner updated and Real Emails dispatched to ${allEmails.length} members!`);
    } catch (err) {
      setBroadcastStatus('⚠️ Banner updated, but email dispatch failed.');
    }

    setBroadcastSubject('');
    setBroadcastMessage('');
    setTimeout(() => setBroadcastStatus(''), 5000);
  };

  // --- FILTERS & VARS ---
  const categories = ['All', 'Fashion & Clothings', 'Bags & Footwear', 'Female Beauty & Perfumes', 'Home & Garden Decor', 'Kitchen & Appliances', 'Electronics & Gadgets'];
  
  const filteredProducts = (() => {
    let filtered = products.filter(p => {
      const matchesCategory = selectedCategory === 'All' || p.category === selectedCategory;
      const matchesSearch = p.title.toLowerCase().includes(searchQuery.toLowerCase()) || p.category.toLowerCase().includes(searchQuery.toLowerCase());
      return matchesCategory && matchesSearch;
    });

    switch (sortOrder) {
      case 'price-asc':
        filtered.sort((a, b) => a.price - b.price);
        break;
      case 'price-desc':
        filtered.sort((a, b) => b.price - a.price);
        break;
      case 'newest':
        filtered.sort((a, b) => b.id - a.id);
        break;
    }
    return filtered;
  })();

  const canUserUpload = currentUser?.role === 'admin' || currentUser?.isEligibleToUpload === true;
  const isUserAdmin = currentUser?.role === 'admin';
  const unreadOrders = isUserAdmin ? storeOrders.filter(o => !seenOrderIds.includes(String(o.id))) : [];

  // Load seen notification IDs for admin & listen for new purchases in real time
  useEffect(() => {
    if (!isUserAdmin || !currentUser?.email) return;
    const storageKey = `shop4everything_seen_orders_${currentUser.email}`;
    try {
      const saved = JSON.parse(localStorage.getItem(storageKey) || '[]');
      if (Array.isArray(saved)) setSeenOrderIds(saved.map(String));
    } catch {}

    const fetchLatestOrders = async () => {
      const { data } = await supabase.from('orders').select('*').order('timestamp', { ascending: false });
      if (data) {
        setStoreOrders(prev => {
          const prevIds = new Set(prev.map(o => String(o.id)));
          const newest = data.find((o: any) => !prevIds.has(String(o.id)));
          if (prev.length > 0 && newest) {
            setLiveOrderToast(newest);
            setTimeout(() => setLiveOrderToast(null), 8000);
          }
          return data;
        });
      }
    };

    const channel = supabase
      .channel('admin-order-alerts')
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'orders' }, (payload) => {
        const newOrd = payload.new as any;
        setStoreOrders(prev => (prev.some(o => String(o.id) === String(newOrd.id)) ? prev : [newOrd, ...prev]));
        setLiveOrderToast(newOrd);
        setTimeout(() => setLiveOrderToast(null), 8000);
      })
      .subscribe();

    const interval = setInterval(fetchLatestOrders, 15000);
    return () => {
      clearInterval(interval);
      supabase.removeChannel(channel);
    };
  }, [isUserAdmin, currentUser?.email]);

  const markOrderSeen = (orderId: string | number) => {
    if (!currentUser?.email) return;
    const idStr = String(orderId);
    setSeenOrderIds(prev => {
      const next = prev.includes(idStr) ? prev : [...prev, idStr];
      localStorage.setItem(`shop4everything_seen_orders_${currentUser.email}`, JSON.stringify(next));
      return next;
    });
  };

  const markAllOrdersSeen = () => {
    if (!currentUser?.email) return;
    const allIds = storeOrders.map(o => String(o.id));
    setSeenOrderIds(allIds);
    localStorage.setItem(`shop4everything_seen_orders_${currentUser.email}`, JSON.stringify(allIds));
  };

  const dashboardMenu = [
    { id: 'overview', label: 'Overview', icon: '📊' },
    { id: 'shop', label: 'Shop Management', icon: '🛍️' },
    { id: 'orders', label: 'My Cart & Orders', icon: '📦' },
    { id: 'broadcast', label: 'Inbox & Broadcasts', icon: '📣' },
    { id: 'policy', label: 'Terms & Return Policy', icon: '📜' },
    { id: 'account', label: currentUser ? 'Account & Logout' : 'Member Login', icon: currentUser ? '👤' : '🔐' },
    { id: 'founder', label: 'Contact Founder', icon: '👑' },
    ...(isUserAdmin ? [
      { id: 'user_carts', label: 'Live User Carts', icon: '🕵️' }, 
      { id: 'customers', label: 'User Roles', icon: '👥' }, 
      { id: 'settings', label: 'Global Settings', icon: '⚙️' }
    ] : [])
  ] as const;

  if (settings.maintenanceMode && !isUserAdmin) {
    return (
      <div style={{ minHeight: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center', background: '#050308', color: '#fff', textAlign: 'center', padding: '20px' }}>
        <div>
          <h1 style={{ fontSize: '2rem', color: '#581c87', marginBottom: '10px' }}>🛠️ We'll be right back!</h1>
          <p style={{ color: '#94a3b8' }}>{settings.storeName} is currently updating inventory. Check back soon.</p>
          <button onClick={() => setIsLoginOpen(true)} style={{ marginTop: '20px', background: 'transparent', border: '1px solid #333', color: '#555', padding: '5px 10px', borderRadius: '5px' }}>Admin Login</button>
        </div>
        
        {isLoginOpen && (
        <div style={{ position: 'fixed', inset: 0, zIndex: 110, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '20px', background: 'rgba(0,0,0,0.75)' }}>
          <div className="glass-card" style={{ maxWidth: '400px', width: '100%', padding: '28px', background: '#111' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '20px' }}>
              <h3 style={{ margin: 0, color: '#9333ea' }}>Admin Bypass</h3>
              <button onClick={() => setIsLoginOpen(false)} style={{ background: 'none', border: 'none', color: '#fff', fontSize: '1.2rem', cursor: 'pointer' }}>✕</button>
            </div>
            <form onSubmit={handleAuthSubmit}>
              <input type="email" value={authEmail} onChange={(e) => setAuthEmail(e.target.value)} placeholder="Admin Email" required style={{ width: '100%', padding: '10px', marginBottom: '10px', borderRadius: '5px', background: '#222', border: 'none', color: '#fff' }} />
              <input type="password" value={authPassword} onChange={(e) => setAuthPassword(e.target.value)} placeholder="Password" style={{ width: '100%', padding: '10px', marginBottom: '10px', borderRadius: '5px', background: '#222', border: 'none', color: '#fff' }} />
              <button type="submit" style={{ width: '100%', padding: '10px', background: '#581c87', color: '#fff', border: 'none', borderRadius: '5px' }}>Unlock</button>
            </form>
          </div>
        </div>
        )}
      </div>
    );
  }

  return (
    <div style={{ minHeight: '100vh', background: isDark ? '#050308' : '#f8fafc', color: isDark ? '#f8fafc' : '#0d0814', transition: 'all 0.3s' }}>
      <Head>
        <title>{settings.storeName} - {settings.storeTagline}</title>
        <meta name="description" content={settings.storeTagline} />
        <meta property="og:title" content={settings.storeName} />
        <meta property="og:description" content={settings.storeTagline} />
        <meta property="og:image" content={settings.storeLogoUrl || '/darlingtina.jpg'} />
        <meta name="twitter:card" content="summary_large_image" />
      </Head>
          <style jsx>{`
      @keyframes scroll-left {
        0% { transform: translateX(0); }
        100% { transform: translateX(-100%); }
      }
    `}</style>

      {/* ===== HEADER NAVIGATION (CENTERED) ===== */}
      <header style={{
        position: 'sticky', top: 0, zIndex: 50,
        background: isDark ? 'rgba(5, 3, 8, 0.88)' : 'rgba(248, 250, 252, 0.88)',
        backdropFilter: 'blur(20px)', borderBottom: `1px solid ${isDark ? 'rgba(255,255,255,0.08)' : 'rgba(0,0,0,0.08)'}`, padding: '12px 20px',
      }}>
        <div style={{ maxWidth: '1200px', margin: '0 auto', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '10px', position: 'relative' }}>
          
          {/* Centered Logo & Title */}
          <div style={{ display: 'flex', alignItems: 'center', gap: '10px', textAlign: 'center' }}>
            {settings.storeLogoUrl ? (
              <img src={settings.storeLogoUrl} alt="Logo" style={{ width: '42px', height: '42px', borderRadius: '12px', objectFit: 'cover' }} />
            ) : (
              <img src="/icon-192.png" alt="Logo" style={{ width: '42px', height: '42px', borderRadius: '12px', objectFit: 'cover', border: '1px solid rgba(88,28,135,0.5)' }} />
            )}
            <div>
              <h1 style={{ fontSize: '1.35rem', fontWeight: '900', margin: 0, background: 'linear-gradient(135deg, #581c87, #9333ea)', WebkitBackgroundClip: 'text', WebkitTextFillColor: 'transparent', letterSpacing: '-0.5px' }}>{settings.storeName}</h1>
              <span style={{ fontSize: '0.72rem', color: isDark ? '#94a3b8' : '#64748b' }}>{settings.storeTagline}</span>
            </div>
          </div>

          {/* Theme Toggle pinned absolutely to the right without shifting the title */}
          <button 
            onClick={() => setIsDark(!isDark)} 
            style={{ 
              position: 'absolute',
              top: '4px',
              right: 0,
              background: isDark ? 'rgba(255,255,255,0.1)' : 'rgba(0,0,0,0.08)', 
              color: isDark ? '#fff' : '#000', 
              border: `1px solid ${isDark ? 'rgba(255,255,255,0.2)' : 'rgba(0,0,0,0.2)'}`, 
              padding: '6px', 
              borderRadius: '50%', 
              fontSize: '0.9rem', 
              cursor: 'pointer', 
              display: 'flex', 
              alignItems: 'center', 
              justifyContent: 'center',
              width: '38px',
              height: '38px'
            }}
            title={isDark ? "Switch to Light Mode" : "Switch to Dark Mode"}
          >
            {isDark ? '☀️' : '🌙'}
          </button>

          {/* Search & Actions Bar */}
          <div style={{ width: '100%', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '10px', flexWrap: 'wrap' }}>
            <div style={{ flex: 1, minWidth: '180px', maxWidth: '400px' }}>
              <input type="text" value={searchQuery} onChange={(e) => setSearchQuery(e.target.value)} placeholder="🔍 Search products..." style={{ width: '100%', padding: '8px 16px', borderRadius: '30px', background: isDark ? 'rgba(0,0,0,0.4)' : '#ffffff', border: `1px solid ${isDark ? 'rgba(255,255,255,0.12)' : 'rgba(0,0,0,0.12)'}`, color: isDark ? '#fff' : '#000', outline: 'none' }} />
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
              {isUserAdmin && (
                <button
                  type="button"
                  onClick={() => setIsNotifModalOpen(true)}
                  style={{ position: 'relative', background: 'rgba(88,28,135,0.28)', color: '#fff', border: '1px solid #581c87', padding: '8px 12px', borderRadius: '30px', fontWeight: '900', fontSize: '0.8rem', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: '5px' }}
                  title="Admin Purchase Notifications"
                >
                  <span>🔔</span>
                  {unreadOrders.length > 0 && (
                    <span style={{ background: '#9333ea', color: '#fff', borderRadius: '999px', padding: '1px 7px', fontSize: '0.72rem', fontWeight: '900' }}>
                      {unreadOrders.length}
                    </span>
                  )}
                </button>
              )}
              {canUserUpload && (
                <>
                  <button onClick={() => setIsUploadOpen(true)} style={{ background: 'linear-gradient(135deg, #9333ea, #6b21a8)', color: '#000', border: 'none', padding: '8px 14px', borderRadius: '30px', fontWeight: '900', fontSize: '0.78rem', cursor: 'pointer' }}>➕ Upload Item</button>
                  {isUserAdmin && (
                    <button onClick={() => setIsBulkOpen(true)} style={{ background: 'rgba(88,28,135,0.35)', color: '#fff', border: '1px solid #9333ea', padding: '8px 14px', borderRadius: '30px', fontWeight: '900', fontSize: '0.78rem', cursor: 'pointer' }}>⚡ AI Bulk / WhatsApp</button>
                  )}
                </>
              )}

              <div style={{ fontSize: '0.7rem', fontWeight: '700', color: '#9333ea', background: 'rgba(107,33,168,0.1)', padding: '4px 10px', borderRadius: '20px', display: 'flex', alignItems: 'center', gap: '4px', whiteSpace: 'nowrap' }}>
                <span>🕒</span> {currentTime}
              </div>

              <button onClick={() => setIsCartOpen(true)} style={{ background: 'linear-gradient(135deg, #581c87, #3b0764)', color: '#fff', border: 'none', padding: '8px 18px', borderRadius: '30px', fontWeight: '900', fontSize: '0.85rem', cursor: 'pointer', display: 'flex', alignItems: 'center', gap: '8px' }}>
                <span>🛒 Cart</span>
                <span style={{ background: '#fff', color: '#581c87', borderRadius: '50%', padding: '2px 8px', fontSize: '0.78rem', fontWeight: '900' }}>{totalCartCount}</span>
              </button>
              <Link href="/track-order" style={{ fontSize: '0.75rem', color: '#9333ea', textDecoration: 'underline', marginLeft: '8px', fontWeight: 'bold' }}>
                Track Order
              </Link>
            </div>
          </div>

        </div>
      </header>

      {/* ===== FLOATING MODERN MENU BUTTON (TOP LEFT - HIDES WHEN DRAWER IS OPEN) ===== */}
      {!isDashboardOpen && (
        <button 
          onClick={() => setIsDashboardOpen(true)} 
          style={{
            position: 'fixed',
            top: '16px',
            left: '16px',
            zIndex: 999,
            background: isDark ? 'rgba(13, 8, 20, 0.95)' : 'rgba(255, 255, 255, 0.95)',
            backdropFilter: 'blur(16px)',
            border: `1px solid ${isDark ? 'rgba(255, 255, 255, 0.25)' : 'rgba(0, 0, 0, 0.2)'}`,
            color: '#9333ea',
            width: '45px',
            height: '45px',
            borderRadius: '50%',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            fontSize: '1.4rem',
            fontWeight: '900',
            cursor: 'pointer',
            boxShadow: '0 8px 25px rgba(0,0,0,0.5)',
            transition: 'all 0.2s ease'
          }}
          title="Open Dashboard Menu"
        >
          ⋮
        </button>
      )}

      {showInstallCard && !isInstalled && (
        <section style={{ maxWidth: '1200px', margin: '20px auto 10px auto', padding: '0 20px' }}>
          <div style={{ border: '1px solid rgba(107,33,168,0.35)', background: 'linear-gradient(135deg, rgba(107,33,168,0.18), rgba(88,28,135,0.14))', borderRadius: '20px', padding: '16px 18px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '12px', flexWrap: 'wrap' }}>
            <div>
              <div style={{ fontWeight: '900', fontSize: '0.88rem', color: '#9333ea', textTransform: 'uppercase' }}>
                {deferredInstallPrompt ? 'Install App' : 'Save to Home Screen'}
              </div>
              <div style={{ fontSize: '0.9rem', color: isDark ? '#f8fafc' : '#0d0814', marginTop: '4px' }}>
                {deferredInstallPrompt 
                  ? `Get the full ${settings.storeName} experience natively on your device.` 
                  : `Tap your browser menu (⋮ or ⇧) and select "Add to Home Screen" to save shortcut.`}
              </div>
            </div>

            {deferredInstallPrompt ? (
              <button onClick={handleInstallClick} style={{ background: 'linear-gradient(135deg, #581c87, #9333ea)', color: '#fff', border: 'none', borderRadius: '999px', padding: '10px 16px', fontWeight: '900', cursor: 'pointer' }}>
                Install Now
              </button>
            ) : (
              <button onClick={() => {
                alert('To save shortcut: Tap your browser share or menu icon, then select "Add to Home Screen".');
              }} style={{ background: 'rgba(255,255,255,0.1)', color: '#fff', border: '1px solid rgba(255,255,255,0.2)', borderRadius: '999px', padding: '10px 16px', fontWeight: '900', cursor: 'pointer' }}>
                How to Save Shortcut
              </button>
            )}
          </div>
        </section>
      )}

      {/* ===== HERO BANNER ===== */}
      <section style={{ maxWidth: '1200px', margin: '20px auto 10px auto', padding: '0 20px', textAlign: 'center' }}>
        <div className="glass-card" style={{ padding: '36px 20px', background: isDark ? 'radial-gradient(ellipse at top, rgba(88,28,135,0.15), rgba(5,3,8,0.6))' : 'radial-gradient(ellipse at top, rgba(107,33,168,0.15), #ffffff)' }}>
          <span style={{ background: 'rgba(88,28,135,0.2)', color: '#581c87', padding: '4px 14px', borderRadius: '20px', fontSize: '0.78rem', fontWeight: '800', textTransform: 'uppercase', letterSpacing: '1px' }}>✨ OFFICIAL STORE</span>
          <h2 style={{ fontSize: 'clamp(1.8rem, 5vw, 3rem)', fontWeight: '900', margin: '12px 0 10px 0', lineHeight: '1.2' }}>{settings.storeName}</h2>
          <p style={{ maxWidth: '640px', margin: '0 auto 20px auto', fontSize: '0.95rem', color: isDark ? '#94a3b8' : '#64748b', lineHeight: '1.6' }}>{settings.storeTagline}</p>
        </div>
      </section>

      {/* ===== LED SCROLLING TICKER ===== */}
<section style={{ maxWidth: '1200px', margin: '0 auto', padding: '0 20px' }}>
  <div style={{
    background: 'linear-gradient(90deg, #000000, #0d0814, #000000)',
    borderRadius: '8px',
    padding: '8px 16px',
    border: '1px solid rgba(88,28,135,0.3)',
    overflow: 'hidden',
    position: 'relative',
    display: 'flex',
    alignItems: 'center',
    gap: '10px'
  }}>
    <span style={{
      background: '#581c87',
      color: '#fff',
      padding: '4px 10px',
      borderRadius: '12px',
      fontSize: '0.65rem',
      fontWeight: '900',
      textTransform: 'uppercase',
      whiteSpace: 'nowrap',
      zIndex: 2
    }}>📣 NEWS</span>
    
    <div style={{
      flex: 1,
      overflow: 'hidden',
      position: 'relative'
    }}>
      <div style={{
        display: 'inline-block',
        whiteSpace: 'nowrap',
        animation: 'scroll-left 20s linear infinite',
        color: '#9333ea',
        fontSize: '0.82rem',
        fontWeight: '700',
        paddingLeft: '100%'
      }}>
        {tickerText}
      </div>
    </div>

    {isUserAdmin && (
      <button 
        onClick={() => {
          setTickerEditText(tickerText);
          setIsEditingTicker(true);
        }}
        style={{
          background: 'rgba(255,255,255,0.1)',
          color: '#fff',
          border: '1px solid rgba(255,255,255,0.2)',
          padding: '4px 8px',
          borderRadius: '6px',
          fontSize: '0.65rem',
          fontWeight: 'bold',
          cursor: 'pointer',
          whiteSpace: 'nowrap',
          zIndex: 2
        }}
      >
        ✏️ Edit
      </button>
    )}
  </div>
</section>

{/* Ticker Edit Modal (Admin Only) */}
{isEditingTicker && isUserAdmin && (
  <div style={{ position: 'fixed', inset: 0, zIndex: 200, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '20px', background: 'rgba(0,0,0,0.85)', backdropFilter: 'blur(12px)' }}>
    <div className="glass-card" style={{ maxWidth: '450px', width: '100%', padding: '24px', background: '#0d0814' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px' }}>
        <h3 style={{ margin: 0, fontSize: '1.1rem', fontWeight: '900', color: '#9333ea' }}>✏️ Edit Ticker Text</h3>
        <button onClick={() => setIsEditingTicker(false)} style={{ background: 'none', border: 'none', color: '#fff', fontSize: '1.2rem', cursor: 'pointer' }}>✕</button>
      </div>
      <textarea 
        value={tickerEditText} 
        onChange={(e) => setTickerEditText(e.target.value)}
        rows={3}
        style={{ width: '100%', padding: '10px', borderRadius: '8px', background: 'rgba(0,0,0,0.4)', border: '1px solid #9333ea', color: '#fff' }}
      />
      <button 
        onClick={async () => {
          setTickerText(tickerEditText);
          setIsEditingTicker(false);
          
          const updatedSettings = { ...settings, ticker_text: tickerEditText };
          setSettings(updatedSettings);

          // If a settings row exists, update it by ID. Otherwise, insert a new one.
          if (settings.id) {
            const { error } = await supabase
              .from('store_settings')
              .update({ ticker_text: tickerEditText })
              .eq('id', settings.id);
            if (error) alert('Error saving ticker: ' + error.message);
          } else {
            const { data, error } = await supabase
              .from('store_settings')
              .insert([updatedSettings])
              .select()
              .single();
            if (data) setSettings(data as StoreSettings);
            if (error) alert('Error saving ticker: ' + error.message);
          }
        }}
        style={{ width: '100%', marginTop: '12px', padding: '10px', borderRadius: '8px', background: '#581c87', color: '#fff', fontWeight: '900', border: 'none', cursor: 'pointer' }}
      >
        💾 Save Ticker
      </button>
    </div>
  </div>
)}

      {activeBroadcast && (
        <section style={{ maxWidth: '1200px', margin: '15px auto 0 auto', padding: '0 20px' }}>
          <div style={{ borderRadius: '18px', padding: '14px 16px', background: 'linear-gradient(135deg, rgba(88,28,135,0.16), rgba(107,33,168,0.12))', border: '1px solid rgba(255,255,255,0.12)' }}>
            <div style={{ fontSize: '0.74rem', fontWeight: '900', color: '#581c87', textTransform: 'uppercase', letterSpacing: '1px' }}>📢 Latest Broadcast</div>
            <div style={{ fontSize: '1rem', fontWeight: '900', marginTop: '4px' }}>{activeBroadcast.subject}</div>
            <div style={{ fontSize: '0.9rem', color: isDark ? '#cbd5e1' : '#475569', marginTop: '6px' }}>{activeBroadcast.message}</div>
          </div>
        </section>
      )}

      {/* ===== BILLBOARD AD BANNER (UNDER BROADCAST - MAX 4 ADS, ROTATES EVERY 1 MIN) ===== */}
      {(billboardAds.length > 0 || currentUser?.role === 'admin') && (
        <section style={{ maxWidth: '1200px', margin: '14px auto 0 auto', padding: '0 20px' }}>
          <div style={{
            position: 'relative',
            borderRadius: '20px',
            overflow: 'hidden',
            border: '1px solid rgba(88,28,135,0.45)',
            background: 'linear-gradient(135deg, #0d0814, #050308)',
            boxShadow: '0 10px 30px rgba(88,28,135,0.2)'
          }}>
            {billboardAds.length > 0 ? (
              (() => {
                const safeIdx = billboardIndex % billboardAds.length;
                const activeAd = billboardAds[safeIdx];
                return (
                  <div style={{ position: 'relative', width: '100%', height: 'clamp(170px, 28vw, 270px)' }}>
                    <img
                      src={activeAd.image}
                      alt={activeAd.title || 'Featured Billboard Ad'}
                      style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }}
                    />
                    <div style={{
                      position: 'absolute',
                      inset: 0,
                      background: 'linear-gradient(to top, rgba(5,3,8,0.9) 0%, rgba(5,3,8,0.25) 55%, rgba(5,3,8,0.1) 100%)',
                      display: 'flex',
                      flexDirection: 'column',
                      justifyContent: 'flex-end',
                      padding: '16px 20px'
                    }}>
                      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '10px', flexWrap: 'wrap' }}>
                        <div>
                          <span style={{ background: '#581c87', color: '#fff', fontSize: '0.68rem', fontWeight: '900', padding: '3px 10px', borderRadius: '999px', textTransform: 'uppercase', letterSpacing: '0.8px' }}>
                            Billboard Ad {safeIdx + 1}/{billboardAds.length}
                          </span>
                          {activeAd.title && (
                            <div style={{ fontSize: 'clamp(1rem, 2.5vw, 1.35rem)', fontWeight: '900', color: '#fff', marginTop: '6px' }}>
                              {activeAd.title}
                            </div>
                          )}
                          {activeAd.subtitle && (
                            <div style={{ fontSize: '0.85rem', color: '#cbd5e1', marginTop: '2px' }}>
                              {activeAd.subtitle}
                            </div>
                          )}
                        </div>

                        {billboardAds.length > 1 && (
                          <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                            <button
                              type="button"
                              onClick={() => setBillboardIndex((safeIdx - 1 + billboardAds.length) % billboardAds.length)}
                              style={{ background: 'rgba(5,3,8,0.75)', color: '#fff', border: '1px solid rgba(88,28,135,0.6)', borderRadius: '50%', width: '30px', height: '30px', cursor: 'pointer', fontWeight: '900' }}
                              title="Previous Ad"
                            >
                              ‹
                            </button>
                            {billboardAds.map((ad, idx) => (
                              <button
                                key={ad.id}
                                type="button"
                                onClick={() => setBillboardIndex(idx)}
                                style={{
                                  width: idx === safeIdx ? '20px' : '8px',
                                  height: '8px',
                                  borderRadius: '999px',
                                  border: 'none',
                                  background: idx === safeIdx ? '#9333ea' : 'rgba(255,255,255,0.35)',
                                  cursor: 'pointer',
                                  transition: 'all 0.25s ease',
                                  padding: 0
                                }}
                                aria-label={`Show ad ${idx + 1}`}
                              />
                            ))}
                            <button
                              type="button"
                              onClick={() => setBillboardIndex((safeIdx + 1) % billboardAds.length)}
                              style={{ background: 'rgba(5,3,8,0.75)', color: '#fff', border: '1px solid rgba(88,28,135,0.6)', borderRadius: '50%', width: '30px', height: '30px', cursor: 'pointer', fontWeight: '900' }}
                              title="Next Ad"
                            >
                              ›
                            </button>
                          </div>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })()
            ) : (
              <div style={{ padding: '20px', textAlign: 'center', color: '#94a3b8', fontSize: '0.88rem' }}>
                <span style={{ color: '#9333ea', fontWeight: '900' }}>📢 Billboard Ad Space</span> — Upload up to 4 ads (auto-rotates every 1 minute).
              </div>
            )}

            {currentUser?.role === 'admin' && (
              <button
                type="button"
                onClick={() => setIsBillboardModalOpen(true)}
                style={{
                  position: 'absolute',
                  top: '10px',
                  right: '10px',
                  background: 'rgba(5,3,8,0.88)',
                  color: '#fff',
                  border: '1px solid #581c87',
                  borderRadius: '999px',
                  padding: '6px 12px',
                  fontSize: '0.74rem',
                  fontWeight: '900',
                  cursor: 'pointer',
                  zIndex: 5
                }}
              >
                ✏️ Manage Billboard Ads ({billboardAds.length}/4)
              </button>
            )}
          </div>
        </section>
      )}

      {/* ===== CATEGORY FILTER ===== */}
      <section style={{ maxWidth: '1200px', margin: '15px auto', padding: '0 20px', overflowX: 'auto' }}>
        <div style={{ display: 'flex', gap: '8px', whiteSpace: 'nowrap' }}>
          {categories.map(cat => (
            <button key={cat} onClick={() => setSelectedCategory(cat)} style={{ padding: '8px 18px', borderRadius: '30px', border: selectedCategory === cat ? 'none' : `1px solid ${isDark ? 'rgba(255,255,255,0.1)' : 'rgba(0,0,0,0.1)'}`, background: selectedCategory === cat ? '#581c87' : isDark ? 'rgba(255,255,255,0.03)' : 'rgba(0,0,0,0.03)', color: selectedCategory === cat ? '#fff' : isDark ? '#fff' : '#000', fontWeight: '800', fontSize: '0.82rem', cursor: 'pointer', transition: 'all 0.2s ease' }}>{cat}</button>
          ))}
          <div style={{ display: 'flex', alignItems: 'center', gap: '10px', marginLeft: 'auto' }}>
            <select
              value={sortOrder}
              onChange={(e) => setSortOrder(e.target.value)}
              style={{ padding: '6px 12px', borderRadius: '20px', background: '#0d0814', color: '#fff', border: '1px solid #333', fontSize: '0.8rem', outline: 'none' }}
            >
              <option value="default">Sort by</option>
              <option value="price-asc">Price: Low to High</option>
              <option value="price-desc">Price: High to Low</option>
              <option value="newest">Newest First</option>
            </select>
          </div>
        </div>
      </section>

      {/* ===== PRODUCTS GRID ===== */}
      <main style={{ maxWidth: '1200px', margin: '20px auto 40px auto', padding: '0 20px' }}>
        <div className="responsive-grid">
          {products.length === 0 && (
            <div style={{ gridColumn: '1 / -1', padding: '20px 0' }}>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(240px, 1fr))', gap: '20px' }}>
                {[1, 2, 3, 4, 5, 6].map((idx) => (
                  <div key={idx} className="glass-card" style={{ height: '320px', borderRadius: '16px', background: 'rgba(255,255,255,0.03)', border: '1px solid rgba(255,255,255,0.06)', display: 'flex', flexDirection: 'column', padding: '16px', gap: '12px' }}>
                    <div style={{ height: '180px', borderRadius: '12px', background: 'rgba(255,255,255,0.06)' }}></div>
                    <div style={{ height: '16px', width: '60%', background: 'rgba(255,255,255,0.08)', borderRadius: '4px' }}></div>
                    <div style={{ height: '14px', width: '80%', background: 'rgba(255,255,255,0.04)', borderRadius: '4px' }}></div>
                  </div>
                ))}
              </div>
              <p style={{ textAlign: 'center', color: '#9333ea', marginTop: '20px', fontWeight: 'bold', fontSize: '0.85rem' }}>⚡ Loading product catalog...</p>
            </div>
          )}
          {filteredProducts.map(product => {
            const cartItem = cart.find(item => item.product.id === product.id);
            const inCartQty = cartItem ? cartItem.quantity : 0;
            return (
              <div key={product.id} className="glass-card" style={{ display: 'flex', flexDirection: 'column', overflow: 'hidden', position: 'relative' }}>
                {isUserAdmin && (
                  <div style={{ position: 'absolute', top: '12px', right: '12px', zIndex: 10, display: 'flex', gap: '6px' }}>
                    <button onClick={() => startEditingProduct(product)} style={{ background: 'rgba(107, 33, 168, 0.9)', color: '#000', border: 'none', padding: '4px 10px', borderRadius: '12px', fontWeight: '900', fontSize: '0.72rem', cursor: 'pointer' }}>✏️ Edit</button>
                    <button onClick={() => handleDeleteProduct(product.id)} style={{ background: 'rgba(88, 28, 135, 0.9)', color: '#fff', border: 'none', padding: '4px 10px', borderRadius: '12px', fontWeight: '900', fontSize: '0.72rem', cursor: 'pointer' }}>🗑️</button>
                  </div>
                )}
                <div 
                  onClick={() => {
                    const activeImages = product.images && product.images.length > 0 ? product.images : [product.image];
                    setViewingProductImages(activeImages);
                  }}
                  style={{ position: 'relative', height: '220px', width: '100%', overflow: 'hidden', background: '#000', cursor: 'pointer' }}
                >
                  <img src={product.image} alt={product.title} style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                  <span style={{ position: 'absolute', top: '12px', left: '12px', background: 'rgba(0,0,0,0.75)', backdropFilter: 'blur(8px)', color: '#fff', padding: '4px 10px', borderRadius: '14px', fontSize: '0.72rem', fontWeight: '800' }}>{product.tag}</span>
<button
                    onClick={async (e) => {
                      e.stopPropagation(); // Added this single line so clicking the heart doesn't open the image viewer
                      if (!currentUser) { alert('Please login to save items'); return; }
                      const isInWishlist = wishlist.find(w => w.id === product.id);
                      let newWishlist;
                      if (isInWishlist) {
                        newWishlist = wishlist.filter(w => w.id !== product.id);
                      } else {
                        newWishlist = [...wishlist, product];
                      }
                      setWishlist(newWishlist);
                      await supabase.from('store_users').update({ wishlist: newWishlist }).eq('email', currentUser.email);
                    }}
                    style={{ background: 'none', border: 'none', color: wishlist.find(w => w.id === product.id) ? '#581c87' : '#fff', fontSize: '1.2rem', cursor: 'pointer', position: 'absolute', top: '10px', right: '50px', zIndex: 5 }}>
                    {wishlist.find(w => w.id === product.id) ? '❤️' : '🤍'}
                  </button>

                  {/* Multi-Image Color Variant Indicator (...) */}
                  {product.images && product.images.length > 1 && (
                    <button 
                      onClick={(e) => {
                        e.stopPropagation();
                        setViewingProductImages(product.images || [product.image]);
                      }}
                      style={{
                        position: 'absolute',
                        bottom: '10px',
                        right: '10px',
                        background: 'rgba(0, 0, 0, 0.8)',
                        backdropFilter: 'blur(8px)',
                        color: '#9333ea',
                        border: '1px solid rgba(107, 33, 168, 0.4)',
                        padding: '4px 10px',
                        borderRadius: '20px',
                        fontSize: '0.8rem',
                        fontWeight: '900',
                        cursor: 'pointer',
                        display: 'flex',
                        alignItems: 'center',
                        gap: '4px',
                        zIndex: 5
                      }}
                      title="View all color variants"
                    >
                      <span>•••</span> <span style={{ fontSize: '0.7rem', color: '#fff' }}>{product.images.length} colors</span>
                    </button>
                  )}
                </div>
                <div style={{ padding: '16px', display: 'flex', flexDirection: 'column', flex: 1, justifyContent: 'space-between' }}>
                  <div>
                   <span style={{ fontSize: '0.72rem', color: '#9333ea', fontWeight: '800', textTransform: 'uppercase' }}>{product.category}</span>
                    <h3 style={{ fontSize: '1rem', fontWeight: '800', margin: '4px 0 6px 0', lineHeight: '1.3' }}>{product.title}</h3>
                    <p style={{ fontSize: '0.8rem', color: isDark ? '#94a3b8' : '#64748b', margin: '0 0 12px 0', lineHeight: '1.4' }}>{product.description}</p>
                    
                    {reviews[product.id] && (
                      <div 
                        onClick={() => setViewingReviewProductId(product.id)}
                        style={{ display: 'flex', alignItems: 'center', gap: '6px', marginTop: '4px', cursor: 'pointer' }}
                        title="Click to read reviews"
                      >
                        <span style={{ color: '#9333ea' }}>{'★'.repeat(Math.round(reviews[product.id].reduce((acc: number, r: any) => acc + r.rating, 0) / reviews[product.id].length))}</span>
                        <span style={{ fontSize: '0.7rem', color: '#9333ea', textDecoration: 'underline' }}>({reviews[product.id].length} Reviews)</span>
                      </div>
                    )}
                    {currentUser && (
                      <button onClick={() => { setReviewProductId(product.id); setShowReviewModal(true); }} style={{ background: '#581c87', color: '#fff', border: 'none', padding: '4px 8px', borderRadius: '4px', fontSize: '0.7rem', cursor: 'pointer', marginTop: '8px', alignSelf: 'flex-start' }}>
                        ⭐ Review
                      </button>
                    )}
                  </div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '10px', marginTop: '12px', borderTop: `1px solid ${isDark ? 'rgba(255,255,255,0.06)' : 'rgba(0,0,0,0.06)'}`, paddingTop: '10px' }}>
                    <div style={{ display: 'flex', alignItems: 'baseline', gap: '8px' }}>
                      <div style={{ fontSize: '1.2rem', fontWeight: '900', color: '#581c87' }}>{settings.currencySymbol}{product.price.toLocaleString()}</div>
                      {product.originalPrice && product.originalPrice > product.price && (
                        <div style={{ fontSize: '0.85rem', color: isDark ? '#64748b' : '#94a3b8', textDecoration: 'line-through', fontWeight: '600' }}>{settings.currencySymbol}{product.originalPrice.toLocaleString()}</div>
                      )}
                    </div>
                    <button onClick={() => addToCart(product)} style={{ width: '100%', background: inCartQty > 0 ? '#581c87' : 'linear-gradient(135deg, #581c87, #3b0764)', color: '#fff', border: 'none', padding: '10px 16px', borderRadius: '20px', fontWeight: '800', fontSize: '0.82rem', cursor: 'pointer', boxShadow: '0 4px 15px rgba(0,0,0,0.2)' }}>{inCartQty > 0 ? `Added to Cart (${inCartQty}) ✓` : '+ Add to Cart'}</button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      </main>

      {/* ===== DASHBOARD DRAWER ===== */}
      {isDashboardOpen && (
        <div style={{ position: 'fixed', inset: 0, zIndex: 120, background: 'rgba(0,0,0,0.72)', backdropFilter: 'blur(8px)' }} onClick={() => setIsDashboardOpen(false)}>
          <div style={{ width: '360px', maxWidth: '90vw', height: '100%', background: isDark ? '#0d0814' : '#ffffff', padding: '20px', boxShadow: '-10px 0 30px rgba(0,0,0,0.35)', display: 'flex', flexDirection: 'column', gap: '16px', overflowY: 'auto' }} onClick={(e) => e.stopPropagation()}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <div>
                <div style={{ fontSize: '0.72rem', fontWeight: '900', color: '#9333ea', textTransform: 'uppercase', letterSpacing: '1px' }}>{currentUser ? `${currentUser.email}` : 'Guest User'}</div>
                <h3 style={{ margin: '4px 0 0 0', fontSize: '1.15rem', fontWeight: '900' }}>Dashboard</h3>
              </div>
              <button onClick={() => setIsDashboardOpen(false)} style={{ background: 'none', border: 'none', color: isDark ? '#fff' : '#000', fontSize: '1.2rem', cursor: 'pointer' }}>✕</button>
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
              {dashboardMenu.map((item) => (
                <button key={item.id} onClick={() => setDashboardSection(item.id as any)} style={{ textAlign: 'left', padding: '10px 12px', borderRadius: '12px', border: dashboardSection === item.id ? '1px solid #581c87' : `1px solid ${isDark ? 'rgba(255,255,255,0.12)' : 'rgba(0,0,0,0.1)'}`, background: dashboardSection === item.id ? 'rgba(88,28,135,0.16)' : isDark ? 'rgba(255,255,255,0.04)' : 'rgba(0,0,0,0.03)', color: isDark ? '#fff' : '#000', fontWeight: '800', cursor: 'pointer' }}>{item.icon} {item.label}</button>
              ))}
            </div>

            <div style={{ borderRadius: '16px', padding: '14px', background: isDark ? 'rgba(255,255,255,0.04)' : 'rgba(0,0,0,0.04)' }}>
              
              {dashboardSection === 'overview' && (
                <div>
                  <div style={{ fontSize: '0.8rem', fontWeight: '900', color: '#581c87', marginBottom: '8px' }}>Overview</div>
                  <div style={{ display: 'grid', gap: '8px' }}>
                    <div style={{ padding: '10px', borderRadius: '12px', background: 'rgba(107,33,168,0.12)' }}><strong>{products.length}</strong> products live</div>
                    <div style={{ padding: '10px', borderRadius: '12px', background: 'rgba(88,28,135,0.12)' }}><strong>{registeredUsers.length}</strong> total registered users</div>
                    <div style={{ padding: '10px', borderRadius: '12px', background: 'rgba(88,28,135,0.12)' }}><strong>{totalCartCount}</strong> items in your cart</div>
                  </div>
                  <div style={{ padding: '10px', borderRadius: '12px', background: 'rgba(107,33,168,0.12)' }}><strong>{totalVisits}</strong> page views</div>
                </div>
              )}

              {dashboardSection === 'shop' && (
                <div>
                  <div style={{ fontSize: '0.8rem', fontWeight: '900', color: '#581c87', marginBottom: '8px' }}>Shop Management</div>
                  {canUserUpload ? (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                      <button onClick={() => { setIsDashboardOpen(false); setIsUploadOpen(true); }} style={{ width: '100%', padding: '10px', borderRadius: '12px', background: 'linear-gradient(135deg, #9333ea, #6b21a8)', color: '#000', fontWeight: '900', border: 'none', cursor: 'pointer' }}>➕ Upload New Item</button>
                      {isUserAdmin && (
                        <button onClick={() => { setIsDashboardOpen(false); setIsBulkOpen(true); }} style={{ width: '100%', padding: '10px', borderRadius: '12px', background: '#3b0764', color: '#fff', fontWeight: '900', border: '1px solid #9333ea', cursor: 'pointer' }}>⚡ Smart AI Bulk & WhatsApp Upload</button>
                      )}
                    </div>
                  ) : (
                    <p style={{ fontSize: '0.85rem', color: '#94a3b8' }}>You need seller/admin permission to upload items.</p>
                  )}
                </div>
              )}

              {dashboardSection === 'orders' && (
  <div>
    <div style={{ fontSize: '0.8rem', fontWeight: '900', color: '#581c87', marginBottom: '8px' }}>Current Cart</div>
    {cart.length === 0 ? <p style={{ fontSize: '0.85rem', color: '#94a3b8', marginBottom: '15px' }}>Your cart is empty.</p> : (
      <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', marginBottom: '15px' }}>
        {cart.map((item) => (
          <div key={item.product.id} style={{ padding: '10px', borderRadius: '12px', background: 'rgba(255,255,255,0.05)' }}>
            <div style={{ fontWeight: '800' }}>{item.product.title}</div>
            <div style={{ fontSize: '0.8rem', color: '#94a3b8' }}>Qty: {item.quantity} • {settings.currencySymbol}{(item.product.price * item.quantity).toLocaleString()}</div>
          </div>
        ))}
      </div>
    )}

    <div style={{ fontSize: '0.8rem', fontWeight: '900', color: '#9333ea', marginBottom: '8px', borderTop: '1px solid rgba(255,255,255,0.1)', paddingTop: '10px' }}>📦 Order History & Logs</div>
    {storeOrders.length === 0 ? (
      <p style={{ fontSize: '0.82rem', color: '#94a3b8' }}>No past orders recorded yet.</p>
    ) : (
      <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', maxHeight: '400px', overflowY: 'auto' }}>
        {storeOrders
          .filter(o => isUserAdmin || o.user_email === currentUser?.email)
          .map((ord) => (
            <div key={ord.id} style={{ padding: '12px', borderRadius: '12px', background: 'rgba(107,33,168,0.06)', border: '1px solid rgba(107,33,168,0.2)' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.75rem', fontWeight: 'bold', color: '#9333ea' }}>
                <span>Order #{ord.id}</span>
                <span style={{ color: ord.status === 'Pending' ? '#581c87' : '#581c87' }}>{ord.status}</span>
              </div>
              <div style={{ fontSize: '0.78rem', color: '#94a3b8', margin: '4px 0' }}>{new Date(ord.created_at).toLocaleString()} • {ord.user_email}</div>
              <div style={{ fontWeight: '900', fontSize: '0.85rem', marginBottom: '10px' }}>Total: {settings.currencySymbol}{ord.grand_total.toLocaleString()}</div>
              
              {isUserAdmin && (
                <>
                  <div style={{ marginTop: '8px', display: 'flex', gap: '8px', flexWrap: 'wrap', marginBottom: '8px' }}>
                    <select
                      value={ord.status}
                      onChange={async (e) => {
                        const newStatus = e.target.value;
                        await supabase.from('orders').update({ status: newStatus }).eq('id', ord.id);
                        setStoreOrders(prev => prev.map(o => o.id === ord.id ? { ...o, status: newStatus } : o));
                      }}
                      style={{ padding: '4px 8px', borderRadius: '6px', background: '#000', color: '#fff', border: '1px solid #333' }}
                    >
                      <option value="Pending">Pending</option>
                      <option value="Processing">Processing</option>
                      <option value="Dispatched">Dispatched</option>
                      <option value="Delivered">Delivered</option>
                      <option value="Cancelled">Cancelled</option>
                    </select>
                    <button
                      onClick={() => window.print()}
                      style={{ padding: '4px 8px', borderRadius: '6px', background: '#9333ea', color: '#000', border: 'none', fontWeight: 'bold' }}
                    >
                      🖨️ Print
                    </button>
                  </div>
                  <button onClick={() => openTrackingEmailModal(ord.user_email, ord.items)} style={{ width: '100%', padding: '8px', borderRadius: '8px', background: 'linear-gradient(135deg, #9333ea, #6b21a8)', color: '#000', fontWeight: '900', border: 'none', cursor: 'pointer', fontSize: '0.75rem' }}>
                    📧 Update Buyer / Dispatch Tracking Email
                  </button>
                </>
              )}
            </div>
          ))}
      </div>
    )}
  </div>
)}

{/* ===== LIVE USER CARTS (ADMIN ONLY) ===== */}
{dashboardSection === 'user_carts' && isUserAdmin && (
  <div>
    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '8px' }}>
      <div style={{ fontSize: '0.8rem', fontWeight: '900', color: '#9333ea' }}>Live User Carts (Real-Time)</div>
      <button
        type="button"
        onClick={async () => {
          const { data } = await supabase.from('store_users').select('*');
          if (data) setRegisteredUsers(data as User[]);
        }}
        style={{ background: '#3b0764', color: '#fff', border: '1px solid #581c87', borderRadius: '8px', padding: '4px 10px', fontSize: '0.7rem', fontWeight: '800', cursor: 'pointer' }}
      >
        🔄 Refresh
      </button>
    </div>
    <p style={{ fontSize: '0.75rem', color: '#94a3b8', marginBottom: '12px' }}>Tap a user to see their currently selected items vs items marked with a PAID tag.</p>
    
    <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
      {registeredUsers.map((u) => {
        const userCart = u.current_cart || [];
        const selectedCount = userCart.filter(i => !i.isPaid).reduce((sum, i) => sum + i.quantity, 0);
        const paidCount = userCart.filter(i => i.isPaid).reduce((sum, i) => sum + i.quantity, 0);
        const isExpanded = selectedUserCart === u.email;
        
        return (
          <div key={u.email} style={{ padding: '10px', borderRadius: '12px', background: 'rgba(255,255,255,0.05)', border: isExpanded ? '1px solid #9333ea' : '1px solid transparent' }}>
            <div 
              onClick={() => setSelectedUserCart(isExpanded ? null : u.email)}
              style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', cursor: 'pointer', gap: '8px' }}
            >
              <div style={{ fontWeight: '800', fontSize: '0.85rem', overflow: 'hidden', textOverflow: 'ellipsis' }}>{u.email}</div>
              <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexShrink: 0 }}>
                <span style={{ fontSize: '0.72rem', fontWeight: 'bold', color: selectedCount > 0 ? '#9333ea' : '#94a3b8' }}>
                  {selectedCount} Selected
                </span>
                {paidCount > 0 && (
                  <span style={{ fontSize: '0.66rem', fontWeight: '900', background: '#581c87', color: '#fff', padding: '2px 7px', borderRadius: '999px' }}>
                    {paidCount} PAID
                  </span>
                )}
              </div>
            </div>

            {isExpanded && (
              <div style={{ marginTop: '12px', borderTop: '1px solid rgba(255,255,255,0.1)', paddingTop: '10px' }}>
                {userCart.length === 0 ? (
                  <p style={{ fontSize: '0.75rem', color: '#94a3b8', margin: 0 }}>This user's cart is currently empty.</p>
                ) : (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                    {userCart.map((item, idx) => (
                      <div key={idx} style={{ background: item.isPaid ? 'rgba(88,28,135,0.18)' : 'rgba(0,0,0,0.35)', padding: '8px', borderRadius: '8px', display: 'flex', gap: '8px', alignItems: 'center', border: item.isPaid ? '1px solid rgba(147,51,234,0.4)' : '1px solid rgba(255,255,255,0.08)' }}>
                        <img 
                          src={item.selectedColorImage || item.product.image} 
                          alt={item.product.title}
                          style={{ width: '40px', height: '40px', borderRadius: '6px', objectFit: 'cover', border: '1px solid rgba(255,255,255,0.2)' }}
                        />
                        <div style={{ flex: 1 }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
                            <span style={{ fontWeight: 'bold', fontSize: '0.8rem' }}>{item.product.title} (Qty: {item.quantity})</span>
                            {item.isPaid ? (
                              <span style={{ fontSize: '0.62rem', fontWeight: '900', background: '#581c87', color: '#fff', padding: '2px 6px', borderRadius: '6px', letterSpacing: '0.5px' }}>
                                ✓ PAID
                              </span>
                            ) : (
                              <span style={{ fontSize: '0.62rem', fontWeight: '800', background: 'rgba(255,255,255,0.1)', color: '#cbd5e1', padding: '2px 6px', borderRadius: '6px' }}>
                                SELECTED
                              </span>
                            )}
                          </div>
                          <div style={{ fontSize: '0.65rem', color: '#9333ea', marginTop: '4px' }}>
                            {item.isPaid && item.paidAt
                              ? `✓ Paid: ${new Date(item.paidAt).toLocaleString()}`
                              : `⏱️ Added: ${item.addedAt ? new Date(item.addedAt).toLocaleString() : 'Just now'}`}
                          </div>
                        </div>
                      </div>
                    ))}
                    
                    <button onClick={() => openTrackingEmailModal(u.email, userCart)} style={{ marginTop: '8px', width: '100%', padding: '8px', borderRadius: '8px', background: '#581c87', color: '#fff', fontWeight: '900', border: 'none', cursor: 'pointer', fontSize: '0.75rem' }}>
                      📧 Email User About These Items
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>
        );
      })}
    </div>
  </div>
)}

              {dashboardSection === 'broadcast' && (
                <div>
                  <div style={{ fontSize: '0.8rem', fontWeight: '900', color: '#581c87', marginBottom: '8px' }}>Inbox & Broadcasts</div>
                  
                  {isUserAdmin && (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '10px', marginBottom: '20px', paddingBottom: '20px', borderBottom: '1px solid rgba(255,255,255,0.1)' }}>
                      <span style={{ fontSize: '0.75rem', fontWeight: 'bold' }}>Send an Automated Broadcast:</span>
                      <input value={broadcastSubject} onChange={(e) => setBroadcastSubject(e.target.value)} placeholder="Subject" style={{ padding: '8px', borderRadius: '8px', background: 'rgba(0,0,0,0.3)', border: '1px solid rgba(255,255,255,0.15)', color: '#fff' }} />
                      <textarea value={broadcastMessage} onChange={(e) => setBroadcastMessage(e.target.value)} rows={3} placeholder="Message body..." style={{ padding: '8px', borderRadius: '8px', background: 'rgba(0,0,0,0.3)', border: '1px solid rgba(255,255,255,0.15)', color: '#fff' }} />
                      
                      <button onClick={handleSendBroadcast} style={{ padding: '10px', borderRadius: '8px', background: 'linear-gradient(135deg, #581c87, #9333ea)', color: '#fff', fontWeight: 'bold', border: 'none', cursor: 'pointer' }}>
                        🚀 Send Automated Broadcast (Banner + Email to All)
                      </button>

                      {broadcastStatus && <div style={{ fontSize: '0.75rem', color: '#9333ea' }}>{broadcastStatus}</div>}
                    </div>
                  )}

                  {/* Broadcast Feed */}
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
                    {broadcasts.length === 0 ? <p style={{ fontSize: '0.85rem', color: '#94a3b8' }}>No messages yet.</p> : 
                      broadcasts.map(b => (
                        <div key={b.id} style={{ padding: '12px', borderRadius: '12px', background: 'rgba(255,255,255,0.05)', borderLeft: '3px solid #581c87', position: 'relative' }}>
                          
                          {/* Admin Delete Button */}
                          {isUserAdmin && (
                            <button 
                              onClick={async () => {
                                if (confirm('Are you sure you want to delete this broadcast?')) {
                                  const { error } = await supabase.from('broadcasts').delete().eq('id', b.id);
                                  if (!error) {
                                    setBroadcasts(prev => prev.filter(item => item.id !== b.id));
                                    if (activeBroadcast?.id === b.id) setActiveBroadcast(null);
                                  } else {
                                    alert('Error deleting broadcast: ' + error.message);
                                  }
                                }
                              }} 
                              style={{ position: 'absolute', top: '10px', right: '10px', background: 'rgba(88, 28, 135, 0.2)', color: '#6b21a8', border: 'none', borderRadius: '6px', padding: '2px 8px', fontSize: '0.7rem', fontWeight: 'bold', cursor: 'pointer' }}>
                              🗑️ Delete
                            </button>
                          )}

                          <div style={{ fontWeight: '800', fontSize: '0.9rem', paddingRight: isUserAdmin ? '50px' : '0' }}>{b.subject}</div>
                          <div style={{ fontSize: '0.8rem', color: '#94a3b8', marginTop: '4px' }}>{b.message}</div>
                          <div style={{ fontSize: '0.65rem', color: '#64748b', marginTop: '8px', textAlign: 'right' }}>Sent by {b.sentBy} on {new Date(b.created_at).toLocaleDateString()}</div>
                        </div>
                      ))
                    }
                  </div>
                </div>
              )}

              {dashboardSection === 'customers' && isUserAdmin && (
                <div>
                  <div style={{ fontSize: '0.8rem', fontWeight: '900', color: '#581c87', marginBottom: '8px' }}>User Management</div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                    {registeredUsers.map((u) => (
                      <div key={u.email} style={{ padding: '10px', borderRadius: '12px', background: 'rgba(255,255,255,0.05)', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                        <div>
                          <div style={{ fontWeight: '800', fontSize: '0.85rem' }}>{u.email}</div>
                          <div style={{ fontSize: '0.75rem', color: u.role === 'admin' ? '#581c87' : u.isEligibleToUpload ? '#9333ea' : '#94a3b8' }}>{u.role.toUpperCase()}</div>
                        </div>
                        {u.role !== 'admin' && (
                          <button onClick={() => toggleUserEligibility(u.email, u.isEligibleToUpload)} style={{ padding: '4px 8px', borderRadius: '6px', fontSize: '0.7rem', fontWeight: 'bold', border: 'none', cursor: 'pointer', background: u.isEligibleToUpload ? '#6b21a8' : '#581c87', color: '#fff' }}>
                            {u.isEligibleToUpload ? 'Revoke Upload' : 'Grant Upload'}
                          </button>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {dashboardSection === 'policy' && (
                <div>
                  <div style={{ fontSize: '0.8rem', fontWeight: '900', color: '#581c87', marginBottom: '10px' }}>Terms & Return Policy</div>
                  <div style={{ padding: '16px', borderRadius: '12px', background: 'rgba(255,255,255,0.05)', color: '#cbd5e1', fontSize: '0.85rem', lineHeight: '1.7', border: '1px solid rgba(255,255,255,0.1)' }}>
                    <strong style={{ color: '#9333ea' }}>1. Payment Terms:</strong>
                    <p style={{ marginBottom: '12px', marginTop: '4px' }}>All orders must be paid in full to the provided official bank accounts before dispatch. Cash on delivery is not supported unless explicitly agreed upon.</p>
                    
                    <strong style={{ color: '#9333ea' }}>2. Return & Exchange Policy:</strong>
                    <p style={{ marginBottom: '12px', marginTop: '4px' }}>Returns are accepted within 3 days of delivery only if the item received is defective or significantly different from the description. Items must be in their original, unused condition.</p>
                    
                    <strong style={{ color: '#9333ea' }}>3. Shipping & Dispatch:</strong>
                    <p style={{ marginBottom: '12px', marginTop: '4px' }}>Orders are dispatched within 24-48 hours after payment confirmation. Delivery times vary by your location.</p>
                    
                    <strong style={{ color: '#9333ea' }}>4. Customer Support:</strong>
                    <p style={{ marginTop: '4px' }}>If you experience any issues with your order, please contact our founder directly via the WhatsApp lines provided in the contact section.</p>
                  </div>
                </div>
              )}

              {dashboardSection === 'founder' && (
                <div>
                  <div style={{ fontSize: '0.8rem', fontWeight: '900', color: '#581c87', marginBottom: '10px' }}>Founder Contact</div>
                  <div style={{ position: 'relative', width: '100px', height: '100px', borderRadius: '50%', overflow: 'hidden', border: '3px solid #581c87', marginBottom: '10px' }}>
                    <img src={authorImage} alt={authorName} style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                  </div>
                  <h4 style={{ margin: '0 0 6px 0', fontSize: '1rem' }}>{authorName}</h4>
                  <p style={{ fontSize: '0.85rem', lineHeight: 1.6, color: '#94a3b8' }}>{authorBio}</p>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '8px', marginTop: '10px' }}>
                    <a href={`https://wa.me/${settings.primaryPhone}`} target="_blank" rel="noreferrer" style={{ background: '#581c87', color: '#fff', padding: '8px 12px', borderRadius: '20px', textDecoration: 'none', fontSize: '0.8rem', fontWeight: '800', textAlign: 'center' }}>💬 Chat on WhatsApp</a>
                    {settings.socialInstagram && <a href={settings.socialInstagram} target="_blank" rel="noreferrer" style={{ background: 'linear-gradient(135deg, #581c87 0%, #3b0764 100%)', color: '#fff', padding: '8px 12px', borderRadius: '20px', textDecoration: 'none', fontSize: '0.8rem', fontWeight: '800', textAlign: 'center' }}>📷 Instagram</a>}
                  </div>
                </div>
              )}

              {dashboardSection === 'account' && (
                <div>
                  <div style={{ fontSize: '0.8rem', fontWeight: '900', color: '#581c87', marginBottom: '10px' }}>Account & Security</div>
                  {currentUser ? (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
                      <div style={{ padding: '12px', borderRadius: '12px', background: 'rgba(255,255,255,0.05)' }}>
                        <div style={{ fontSize: '0.75rem', color: '#94a3b8' }}>Logged in as:</div>
                        <div style={{ fontWeight: '800', fontSize: '0.9rem', color: '#9333ea' }}>{currentUser.email}</div>
                        <div style={{ fontSize: '0.75rem', fontWeight: 'bold', color: isUserAdmin ? '#581c87' : '#581c87', marginTop: '4px' }}>Role: {currentUser.role.toUpperCase()}</div>
                      </div>
                      <button onClick={() => { setIsDashboardOpen(false); handleLogout(); }} style={{ width: '100%', padding: '10px', borderRadius: '12px', background: '#6b21a8', color: '#fff', fontWeight: '900', border: 'none', cursor: 'pointer' }}>🚪 Logout from Account</button>
                    </div>
                  ) : (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
                      <p style={{ fontSize: '0.85rem', color: '#94a3b8' }}>You are not logged in. Access your member account or register below.</p>
                      <button onClick={() => { setIsDashboardOpen(false); setIsLoginOpen(true); }} style={{ width: '100%', padding: '12px', borderRadius: '12px', background: 'linear-gradient(135deg, #581c87, #9333ea)', color: '#fff', fontWeight: '900', border: 'none', cursor: 'pointer' }}>🔐 Open Login / Register</button>
                    </div>
                  )}
                </div>
              )}

              {dashboardSection === 'settings' && isUserAdmin && (
                <div>
                  <div style={{ fontSize: '0.8rem', fontWeight: '900', color: '#581c87', marginBottom: '8px' }}>Global Settings</div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
                    <div><label style={{fontSize:'0.7rem'}}>Store Name</label><input value={settings.storeName} onChange={(e) => setSettings({...settings, storeName: e.target.value})} style={{ width: '100%', padding: '8px', borderRadius: '8px', background: 'rgba(0,0,0,0.3)', border: '1px solid rgba(255,255,255,0.15)', color: '#fff' }} /></div>
                    <div><label style={{fontSize:'0.7rem'}}>Tagline</label><input value={settings.storeTagline} onChange={(e) => setSettings({...settings, storeTagline: e.target.value})} style={{ width: '100%', padding: '8px', borderRadius: '8px', background: 'rgba(0,0,0,0.3)', border: '1px solid rgba(255,255,255,0.15)', color: '#fff' }} /></div>
                    <div><label style={{fontSize:'0.7rem'}}>Currency Symbol</label><input value={settings.currencySymbol} onChange={(e) => setSettings({...settings, currencySymbol: e.target.value})} style={{ width: '100%', padding: '8px', borderRadius: '8px', background: 'rgba(0,0,0,0.3)', border: '1px solid rgba(255,255,255,0.15)', color: '#fff' }} /></div>
                    <div><label style={{fontSize:'0.7rem'}}>Delivery Fee (Amount)</label><input type="number" value={settings.deliveryFee} onChange={(e) => setSettings({...settings, deliveryFee: Number(e.target.value)})} style={{ width: '100%', padding: '8px', borderRadius: '8px', background: 'rgba(0,0,0,0.3)', border: '1px solid rgba(255,255,255,0.15)', color: '#fff' }} /></div>
                    <div><label style={{fontSize:'0.7rem'}}>Primary Phone (No + sign)</label><input value={settings.primaryPhone} onChange={(e) => setSettings({...settings, primaryPhone: e.target.value})} style={{ width: '100%', padding: '8px', borderRadius: '8px', background: 'rgba(0,0,0,0.3)', border: '1px solid rgba(255,255,255,0.15)', color: '#fff' }} /></div>
                    
                    <div style={{ display: 'flex', alignItems: 'center', gap: '10px', marginTop: '10px', background: 'rgba(88,28,135,0.1)', padding: '10px', borderRadius: '8px' }}>
                      <input type="checkbox" checked={settings.maintenanceMode} onChange={(e) => setSettings({...settings, maintenanceMode: e.target.checked})} style={{ width: '20px', height: '20px' }} />
                      <label style={{ fontSize: '0.8rem', fontWeight: 'bold' }}>Enable Maintenance Mode (Hides store from buyers)</label>
                    </div>

                    <button onClick={handleSaveSettings} style={{ padding: '10px', borderRadius: '12px', background: 'linear-gradient(135deg, #9333ea, #6b21a8)', color: '#000', fontWeight: '900', border: 'none', cursor: 'pointer', marginTop: '10px' }}>⚙️ Save All Settings Globally</button>
                    {broadcastStatus && <div style={{ fontSize: '0.75rem', color: '#9333ea', textAlign: 'center' }}>{broadcastStatus}</div>}
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* ===== CART DRAWER ===== */}
      {isCartOpen && (
        <div style={{ position: 'fixed', inset: 0, zIndex: 100, display: 'flex', justifyContent: 'flex-end', background: 'rgba(0,0,0,0.6)', backdropFilter: 'blur(8px)' }}>
          <div style={{ width: '100%', maxWidth: '460px', background: isDark ? '#050308' : '#ffffff', height: '100%', display: 'flex', flexDirection: 'column', boxShadow: '-10px 0 40px rgba(0,0,0,0.5)', borderLeft: `1px solid ${isDark ? 'rgba(255,255,255,0.1)' : 'rgba(0,0,0,0.1)'}` }}>
            <div style={{ padding: '20px', borderBottom: `1px solid ${isDark ? 'rgba(255,255,255,0.08)' : 'rgba(0,0,0,0.08)'}`, display: 'flex', alignItems: 'center', justifyContent: 'space-between' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}><span style={{ fontSize: '1.4rem' }}>🛒</span><h2 style={{ fontSize: '1.2rem', fontWeight: '900', margin: 0 }}>Shopping Cart</h2></div>
              <button onClick={() => setIsCartOpen(false)} style={{ background: 'none', border: 'none', color: isDark ? '#fff' : '#000', fontSize: '1.4rem', cursor: 'pointer' }}>✕</button>
            </div>

            <div style={{ flex: 1, overflowY: 'auto', padding: '20px', display: 'flex', flexDirection: 'column', gap: '14px' }}>
              {cart.length === 0 ? (
                <div style={{ textAlign: 'center', margin: 'auto 0', color: isDark ? '#94a3b8' : '#64748b' }}>🛒 Your cart is empty.<br/>Browse items and add to cart!</div>
              ) : (
                cart.map((item, idx) => (
                  <div key={`${item.product.id}-${item.isPaid ? 'paid' : 'unpaid'}-${idx}`} style={{ display: 'flex', gap: '12px', alignItems: 'center', background: item.isPaid ? 'rgba(88,28,135,0.16)' : (isDark ? 'rgba(255,255,255,0.03)' : 'rgba(0,0,0,0.03)'), padding: '12px', borderRadius: '16px', border: item.isPaid ? '1px solid rgba(147,51,234,0.45)' : `1px solid ${isDark ? 'rgba(255,255,255,0.06)' : 'rgba(0,0,0,0.06)'}`, opacity: item.isPaid ? 0.85 : 1 }}>
                    <img src={item.selectedColorImage || item.product.image} alt={item.product.title} style={{ width: '60px', height: '60px', objectFit: 'cover', borderRadius: '12px', border: '1px solid rgba(88,28,135,0.3)' }} />
                    <div style={{ flex: 1 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap', marginBottom: '4px' }}>
                        <h4 style={{ margin: 0, fontSize: '0.88rem', fontWeight: '800' }}>{item.product.title}</h4>
                        {item.isPaid && (
                          <span style={{ fontSize: '0.62rem', fontWeight: '900', background: '#581c87', color: '#fff', padding: '2px 7px', borderRadius: '6px' }}>✓ PAID</span>
                        )}
                      </div>
                      <div style={{ fontSize: '0.85rem', color: '#9333ea', fontWeight: '900' }}>{settings.currencySymbol}{item.product.price.toLocaleString()}</div>
                      {!item.isPaid ? (
                        <div style={{ display: 'flex', alignItems: 'center', gap: '8px', marginTop: '6px' }}>
                          <button onClick={() => updateQuantity(item.product.id, -1, false)} style={{ width: '24px', height: '24px', borderRadius: '50%', background: 'rgba(255,255,255,0.1)', color: isDark ? '#fff' : '#000', border: 'none', cursor: 'pointer', fontWeight: 'bold' }}>-</button>
                          <span style={{ fontSize: '0.82rem', fontWeight: '800' }}>{item.quantity}</span>
                          <button onClick={() => updateQuantity(item.product.id, 1, false)} style={{ width: '24px', height: '24px', borderRadius: '50%', background: 'rgba(255,255,255,0.1)', color: isDark ? '#fff' : '#000', border: 'none', cursor: 'pointer', fontWeight: 'bold' }}>+</button>
                        </div>
                      ) : (
                        <div style={{ fontSize: '0.72rem', color: '#94a3b8', marginTop: '4px' }}>Qty: {item.quantity} • Payment sent</div>
                      )}
                    </div>
                    <div style={{ textAlign: 'right' }}>
                      <div style={{ fontSize: '0.9rem', fontWeight: '900' }}>{settings.currencySymbol}{(item.product.price * item.quantity).toLocaleString()}</div>
                      <button onClick={() => removeFromCart(item.product.id, Boolean(item.isPaid))} style={{ background: 'none', border: 'none', color: '#9333ea', cursor: 'pointer', fontSize: '0.75rem', marginTop: '8px', fontWeight: 'bold' }}>Delete</button>
                    </div>
                  </div>
                ))
              )}
            </div>

            <div style={{ padding: '20px', borderTop: `1px solid ${isDark ? 'rgba(255,255,255,0.08)' : 'rgba(0,0,0,0.08)'}`, background: isDark ? 'rgba(0,0,0,0.3)' : '#f8fafc' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '8px', fontSize: '0.9rem' }}><span style={{ color: isDark ? '#94a3b8' : '#64748b' }}>Selected Items Subtotal:</span><span style={{ fontWeight: '800' }}>{settings.currencySymbol}{cartSubtotal.toLocaleString()}</span></div>
              <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '16px', fontSize: '0.9rem' }}><span style={{ color: isDark ? '#94a3b8' : '#64748b' }}>Delivery Fee:</span><span style={{ fontWeight: '800' }}>{settings.deliveryFee > 0 ? `${settings.currencySymbol}${settings.deliveryFee.toLocaleString()}` : 'Talk to Seller'}</span></div>
              <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: '16px', fontSize: '1.2rem', fontWeight: '900' }}><span>Grand Total:</span><span style={{ color: '#9333ea' }}>{settings.currencySymbol}{grandTotal.toLocaleString()}</span></div>

              <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
                <button 
                  type="button"
                  onClick={() => {
                    if (unpaidCart.length === 0) return;
                    setIsCheckoutModalOpen(true); // Triggers the bank popup
                  }}
                  style={{ background: '#581c87', color: '#fff', padding: '14px', borderRadius: '30px', border: 'none', textAlign: 'center', fontWeight: '900', fontSize: '0.92rem', boxShadow: '0 4px 20px rgba(88,28,135,0.4)', cursor: 'pointer', pointerEvents: unpaidCart.length === 0 ? 'none' : 'auto', opacity: unpaidCart.length === 0 ? 0.5 : 1 }}
                >
                  SEND ORDERS NOW
                </button>
                <a href={generateWhatsAppLink(settings.backupPhone)} target="_blank" rel="noreferrer" style={{ background: 'rgba(255,255,255,0.06)', color: isDark ? '#fff' : '#000', border: `1px solid ${isDark ? 'rgba(255,255,255,0.2)' : 'rgba(0,0,0,0.2)'}`, padding: '10px', borderRadius: '30px', textDecoration: 'none', textAlign: 'center', fontWeight: '800', fontSize: '0.8rem', pointerEvents: unpaidCart.length === 0 ? 'none' : 'auto', opacity: unpaidCart.length === 0 ? 0.5 : 1 }}>📞 Backup Line ({settings.backupPhone}) →</a>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ===== ADMIN TRACKING & DISPATCH EMAIL MODAL ===== */}
      {isTrackingModalOpen && isUserAdmin && (
        <div style={{ position: 'fixed', inset: 0, zIndex: 160, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '20px', background: 'rgba(0,0,0,0.85)', backdropFilter: 'blur(12px)' }}>
          <div className="glass-card" style={{ maxWidth: '460px', width: '100%', padding: '24px', background: isDark ? '#0d0814' : '#ffffff' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px' }}>
              <h3 style={{ margin: 0, fontSize: '1.1rem', fontWeight: '900', color: '#9333ea' }}>📧 Dispatch Order Status</h3>
              <button onClick={() => setIsTrackingModalOpen(false)} style={{ background: 'none', border: 'none', color: isDark ? '#fff' : '#000', fontSize: '1.2rem', cursor: 'pointer' }}>✕</button>
            </div>
            
            <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
              <div>
                <label style={{ fontSize: '0.75rem', fontWeight: 'bold' }}>To: Buyer Email</label>
                <input type="text" readOnly value={trackingEmail} style={{ width: '100%', padding: '10px', borderRadius: '8px', background: 'rgba(0,0,0,0.4)', border: '1px solid rgba(255,255,255,0.1)', color: '#94a3b8' }} />
              </div>
              
              <div>
                <label style={{ fontSize: '0.75rem', fontWeight: 'bold' }}>Subject</label>
                <input type="text" value={trackingSubject} onChange={(e) => setTrackingSubject(e.target.value)} style={{ width: '100%', padding: '10px', borderRadius: '8px', background: 'rgba(0,0,0,0.4)', border: '1px solid #9333ea', color: '#fff' }} />
              </div>

              <div>
                <label style={{ fontSize: '0.75rem', fontWeight: 'bold' }}>Message Body (Editable)</label>
                <textarea rows={4} value={trackingMessage} onChange={(e) => setTrackingMessage(e.target.value)} style={{ width: '100%', padding: '10px', borderRadius: '8px', background: 'rgba(0,0,0,0.4)', border: '1px solid #9333ea', color: '#fff' }} />
              </div>

              <div style={{ padding: '12px', background: 'rgba(88,28,135,0.1)', borderRadius: '8px', border: '1px solid rgba(88,28,135,0.3)' }}>
                <div style={{ fontSize: '0.75rem', fontWeight: 'bold', color: '#581c87', marginBottom: '6px' }}>Items Attached to this Email:</div>
                {trackingItems.map((item, idx) => (
                  <div key={idx} style={{ fontSize: '0.8rem', color: '#fff', marginBottom: '4px' }}>
                    • {item.title || item.product?.title} (Qty: {item.quantity})
                  </div>
                ))}
              </div>

              <button 
                onClick={handleDispatchTrackingEmail}
                style={{ width: '100%', padding: '14px', borderRadius: '30px', background: 'linear-gradient(135deg, #9333ea, #6b21a8)', color: '#000', fontWeight: '900', border: 'none', cursor: 'pointer', marginTop: '10px', boxShadow: '0 4px 15px rgba(107,33,168,0.3)' }}
              >
                🚀 Dispatch Personal Update Now
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ===== CHECKOUT BANK DETAILS MODAL ===== */}
      {isCheckoutModalOpen && (
        <div style={{ position: 'fixed', inset: 0, zIndex: 140, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '20px', background: 'rgba(0,0,0,0.85)', backdropFilter: 'blur(12px)' }}>
          <div className="glass-card" style={{ maxWidth: '420px', width: '100%', padding: '24px', background: isDark ? '#0d0814' : '#ffffff' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px' }}>
              <h3 style={{ margin: 0, fontSize: '1.2rem', fontWeight: '900', color: '#9333ea' }}>🏦 Secure Payment</h3>
              <button onClick={() => setIsCheckoutModalOpen(false)} style={{ background: 'none', border: 'none', color: isDark ? '#fff' : '#000', fontSize: '1.2rem', cursor: 'pointer' }}>✕</button>
            </div>
            
            <p style={{ fontSize: '0.85rem', color: '#94a3b8', marginBottom: '16px' }}>
              To complete your order of <strong style={{ color: '#581c87', fontSize: '1rem' }}>{settings.currencySymbol}{grandTotal.toLocaleString()}</strong>, please transfer the exact amount to any of our official accounts below:
            </p>

            <div style={{ background: 'rgba(255,255,255,0.05)', padding: '16px', borderRadius: '12px', marginBottom: '12px', border: '1px solid rgba(107,33,168,0.3)' }}>
              <div style={{ fontSize: '0.75rem', color: '#581c87', fontWeight: '900', marginBottom: '4px', textTransform: 'uppercase' }}>Option 1: OPay</div>
              <div style={{ fontWeight: '900', fontSize: '1.1rem', letterSpacing: '1px' }}>6110935365</div>
              <div style={{ fontSize: '0.85rem', color: '#cbd5e1' }}>DARLINGTINA Chiamaka JUDE</div>
            </div>

            <div style={{ background: 'rgba(255,255,255,0.05)', padding: '16px', borderRadius: '12px', marginBottom: '24px', border: '1px solid rgba(107,33,168,0.3)' }}>
              <div style={{ fontSize: '0.75rem', color: '#581c87', fontWeight: '900', marginBottom: '4px', textTransform: 'uppercase' }}>Option 2: Guaranty Trust Bank (GTB)</div>
              <div style={{ fontWeight: '900', fontSize: '1.1rem', letterSpacing: '1px' }}>0939827195</div>
              <div style={{ fontSize: '0.85rem', color: '#cbd5e1' }}>Darlingtina Chiamaka Jude</div>
            </div>

            <button 
              onClick={async () => {
                const paidTimestamp = new Date().toISOString();
                const itemsToPay = unpaidCart;
                if (itemsToPay.length === 0) return;

                // Open WhatsApp link to send the order evidence
                window.open(generateWhatsAppLink(settings.primaryPhone), '_blank');

                // Mark paid items with a PAID tag & timestamp so admins can differentiate them from newly selected items
                const updatedCart = cart.map(item =>
                  !item.isPaid ? { ...item, isPaid: true, paidAt: paidTimestamp } : item
                );
                setCart(updatedCart);
                localStorage.setItem('shop4everything_cart', JSON.stringify(updatedCart));

                if (currentUser?.email) {
                  supabase.from('store_users')
                    .update({ current_cart: updatedCart })
                    .eq('email', currentUser.email)
                    .then(() => {
                      setRegisteredUsers(prev =>
                        prev.map(u => u.email === currentUser.email ? { ...u, current_cart: updatedCart } : u)
                      );
                    });
                }

                // Save order to Supabase database in background
                const buyerEmail = currentUser?.email || 'guest@shop4everything.com';
                const itemsSummary = itemsToPay.map(i => `${i.product.title} x${i.quantity}`).join(', ');
                const orderPayload = {
                  customer_name: buyerEmail,
                  email: buyerEmail,
                  service: itemsSummary,
                  price: grandTotal,
                  status: 'Pending'
                };
                supabase.from('orders').insert([orderPayload]).select().single().then(({ data }) => {
                  if (data) setStoreOrders(prev => [data, ...prev]);
                });

                // Notify all admins via Email in background
                const itemsDetailLines = itemsToPay
                  .map(i => `• ${i.product.title} (Qty: ${i.quantity}) — ${settings.currencySymbol}${(i.product.price * i.quantity).toLocaleString()}`)
                  .join('\n');
                fetch('/api/send-email', {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({
                    to: adminEmails,
                    subject: `🛒 New Purchase Alert! (${settings.currencySymbol}${grandTotal.toLocaleString()}) - ${buyerEmail}`,
                    message: `A customer just completed a purchase on ${settings.storeName}!\n\nBuyer: ${buyerEmail}\nTotal Paid: ${settings.currencySymbol}${grandTotal.toLocaleString()}\nTime: ${new Date().toLocaleString()}\n\nItems Purchased:\n${itemsDetailLines}\n\nOpen the Admin Dashboard to view live cart & order details.`,
                    type: 'order_alert',
                    storeName: settings.storeName
                  })
                }).catch(() => {});

                // Close the modals
                setIsCheckoutModalOpen(false);
                setIsCartOpen(false);
              }}
              style={{ width: '100%', padding: '14px', borderRadius: '30px', background: 'linear-gradient(135deg, #581c87, #3b0764)', color: '#fff', fontWeight: '900', border: 'none', cursor: 'pointer', boxShadow: '0 4px 15px rgba(88,28,135,0.3)' }}
            >
              ✓ I HAVE MADE PAYMENT
            </button>
          </div>
        </div>
      )}

      {/* ===== AUTHENTICATION MODAL (REGISTER vs LOGIN + REMEMBER ME) ===== */}
      {isLoginOpen && (
        <div style={{ position: 'fixed', inset: 0, zIndex: 110, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '20px', background: 'rgba(0,0,0,0.75)', backdropFilter: 'blur(10px)' }}>
          <div className="glass-card" style={{ maxWidth: '400px', width: '100%', padding: '28px' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '20px' }}>
              <h3 style={{ margin: 0, fontSize: '1.2rem', fontWeight: '900', color: '#9333ea' }}>
                {authMode === 'login' ? '🔐 Member Login' : '📝 Guest Registration'}
              </h3>
              <button onClick={() => setIsLoginOpen(false)} style={{ background: 'none', border: 'none', color: '#fff', fontSize: '1.2rem', cursor: 'pointer' }}>✕</button>
            </div>

            {/* Mode Switch Tabs */}
            <div style={{ display: 'flex', gap: '10px', marginBottom: '20px', background: 'rgba(255,255,255,0.05)', padding: '4px', borderRadius: '12px' }}>
              <button type="button" onClick={() => { setAuthMode('login'); setAuthFeedback(null); }} style={{ flex: 1, padding: '8px', borderRadius: '8px', border: 'none', background: authMode === 'login' ? '#581c87' : 'transparent', color: '#fff', fontWeight: 'bold', fontSize: '0.8rem', cursor: 'pointer' }}>Login</button>
              <button type="button" onClick={() => { setAuthMode('register'); setAuthFeedback(null); }} style={{ flex: 1, padding: '8px', borderRadius: '8px', border: 'none', background: authMode === 'register' ? '#581c87' : 'transparent', color: '#fff', fontWeight: 'bold', fontSize: '0.8rem', cursor: 'pointer' }}>Register</button>
            </div>

            {authFeedback && (
              <div style={{
                marginBottom: '14px',
                padding: '10px 12px',
                borderRadius: '10px',
                fontSize: '0.8rem',
                fontWeight: '700',
                background: authFeedback.type === 'error' ? 'rgba(88,28,135,0.35)' : 'rgba(107,33,168,0.25)',
                border: `1px solid ${authFeedback.type === 'error' ? '#9333ea' : '#581c87'}`,
                color: '#fff'
              }}>
                {authFeedback.message}
              </div>
            )}

            <form onSubmit={handleAuthSubmit}>
              <div style={{ marginBottom: '14px' }}>
                <label style={{ fontSize: '0.78rem', fontWeight: 'bold', display: 'block', marginBottom: '4px' }}>Email Address</label>
                <input type="email" value={authEmail} onChange={(e) => setAuthEmail(e.target.value)} placeholder="e.g. user@email.com" required style={{ width: '100%', padding: '10px', borderRadius: '10px', background: 'rgba(0,0,0,0.3)', border: '1px solid rgba(255,255,255,0.15)', color: '#fff' }} />
              </div>

              <div style={{ marginBottom: '14px' }}>
                <label style={{ fontSize: '0.78rem', fontWeight: 'bold', display: 'block', marginBottom: '4px' }}>Password</label>
                <input type="password" value={authPassword} onChange={(e) => setAuthPassword(e.target.value)} placeholder="••••••••" required style={{ width: '100%', padding: '10px', borderRadius: '10px', background: 'rgba(0,0,0,0.3)', border: '1px solid rgba(255,255,255,0.15)', color: '#fff' }} />
              </div>

              {/* Remember Me Checkbox & Forgot Password Link */}
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '20px' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                  <input type="checkbox" checked={rememberMe} onChange={(e) => setRememberMe(e.target.checked)} id="rememberMe" style={{ width: '16px', height: '16px', accentColor: '#581c87' }} />
                  <label htmlFor="rememberMe" style={{ fontSize: '0.8rem', cursor: 'pointer', color: '#cbd5e1' }}>Remember me</label>
                </div>

                {authMode === 'login' && (
                  <button 
                    type="button" 
                    onClick={handlePasswordReset} 
                    style={{ background: 'none', border: 'none', color: '#9333ea', fontSize: '0.78rem', cursor: 'pointer', fontWeight: 'bold' }}>
                    Forgot Password?
                  </button>
                )}
              </div>

              <button
                type="submit"
                disabled={isAuthLoading}
                style={{ width: '100%', padding: '12px', background: 'linear-gradient(135deg, #581c87, #9333ea)', color: '#fff', border: 'none', borderRadius: '30px', fontWeight: '900', fontSize: '0.9rem', cursor: isAuthLoading ? 'wait' : 'pointer', opacity: isAuthLoading ? 0.7 : 1 }}
              >
                {isAuthLoading
                  ? (authMode === 'login' ? '⏳ Signing in...' : '⏳ Creating account...')
                  : (authMode === 'login' ? '🚀 Secure Login' : '✨ Register & Get Welcome Email')}
              </button>
            </form>
          </div>
        </div>
      )}

      {/* ===== UPLOAD ITEM MODAL (MULTI-IMAGE / COLOR VARIANTS) ===== */}
      {isUploadOpen && (
        <div style={{ position: 'fixed', inset: 0, zIndex: 110, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '20px', background: 'rgba(0,0,0,0.75)', backdropFilter: 'blur(10px)' }}>
          <div className="glass-card" style={{ maxWidth: '500px', width: '100%', padding: '28px', maxHeight: '90vh', overflowY: 'auto' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '20px' }}>
              <h3 style={{ margin: 0, fontSize: '1.2rem', fontWeight: '900', color: '#9333ea' }}>➕ Upload Item</h3>
              <button onClick={() => setIsUploadOpen(false)} style={{ background: 'none', border: 'none', color: '#fff', fontSize: '1.2rem', cursor: 'pointer' }}>✕</button>
            </div>
            <form onSubmit={handleAddNewProduct}>
              <div style={{ marginBottom: '12px' }}><label style={{ fontSize: '0.78rem', fontWeight: 'bold' }}>Title</label><input type="text" value={newTitle} onChange={(e) => setNewTitle(e.target.value)} required style={{ width: '100%', padding: '10px', borderRadius: '10px', background: 'rgba(0,0,0,0.3)', border: '1px solid rgba(255,255,255,0.15)', color: '#fff' }} /></div>
              <div style={{ marginBottom: '12px' }}><label style={{ fontSize: '0.78rem', fontWeight: 'bold' }}>Category</label><select value={newCategory} onChange={(e) => setNewCategory(e.target.value)} style={{ width: '100%', padding: '10px', borderRadius: '10px', background: '#050308', border: '1px solid rgba(255,255,255,0.15)', color: '#fff' }}>{categories.filter(c => c !== 'All').map(c => <option key={c} value={c}>{c}</option>)}</select></div>
              <div style={{ display: 'flex', gap: '10px', marginBottom: '12px' }}>
                <div style={{ flex: 1 }}><label style={{ fontSize: '0.78rem', fontWeight: 'bold' }}>Actual Price</label><input type="number" value={newPrice} onChange={(e) => setNewPrice(e.target.value)} required style={{ width: '100%', padding: '10px', borderRadius: '10px', background: 'rgba(0,0,0,0.3)', border: '1px solid rgba(255,255,255,0.15)', color: '#fff' }} /></div>
                <div style={{ flex: 1 }}><label style={{ fontSize: '0.78rem', fontWeight: 'bold' }}>Fake Price (Optional)</label><input type="number" value={newOriginalPrice} onChange={(e) => setNewOriginalPrice(e.target.value)} style={{ width: '100%', padding: '10px', borderRadius: '10px', background: 'rgba(0,0,0,0.3)', border: '1px solid rgba(255,255,255,0.15)', color: '#fff' }} /></div>
              </div>

              {/* COMPRESSOR QUALITY SLIDER FOR UPLOADS */}
              <div style={{ marginBottom: '14px', background: 'rgba(107,33,168,0.08)', padding: '10px', borderRadius: '12px', border: '1px solid rgba(107,33,168,0.2)' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '4px' }}>
                  <label style={{ fontSize: '0.78rem', fontWeight: 'bold', color: '#9333ea' }}>⚡ Active Image Compressor Quality</label>
                  <span style={{ fontSize: '0.75rem', fontWeight: '900', color: '#fff' }}>{Math.round(compressionQuality * 100)}%</span>
                </div>
                <input 
                  type="range" 
                  min="0.35" 
                  max="0.95" 
                  step="0.05" 
                  value={compressionQuality} 
                  onChange={(e) => setCompressionQuality(parseFloat(e.target.value))} 
                  style={{ width: '100%', accentColor: '#9333ea', cursor: 'pointer' }} 
                />
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: '4px' }}>
                  <span style={{ fontSize: '0.65rem', color: '#94a3b8' }}>Applies instantly to all new uploads & saves preference.</span>
                 {currentUser && adminEmails.includes(currentUser.email) && (
                    <button 
                      type="button" 
                      onClick={compressExistingProductsInSupabase}
                      style={{ background: '#581c87', color: '#fff', border: 'none', padding: '2px 8px', borderRadius: '6px', fontSize: '0.65rem', fontWeight: '900', cursor: 'pointer' }}
                    >
                      🚀 Compress All Old DB Items
                    </button>
                  )}
                </div>
              </div>
              
              {/* Multi-Image File Selection */}
              <div style={{ marginBottom: '14px' }}>
                <label style={{ fontSize: '0.78rem', fontWeight: 'bold', display: 'block', marginBottom: '4px' }}>📷 Upload Color Variant Images (Select multiple)</label>
                <input type="file" accept="image/*" multiple onChange={(e) => handleMultipleFilesChange(e, setNewImagesList)} style={{ width: '100%', padding: '8px', borderRadius: '10px', background: 'rgba(255,255,255,0.06)', border: '1px dashed #9333ea', color: '#fff' }} />
                {newImagesList.length > 0 && (
                  <div style={{ display: 'flex', gap: '8px', overflowX: 'auto', marginTop: '10px', paddingBottom: '4px' }}>
                    {newImagesList.map((img, idx) => (
                      <img key={idx} src={img} alt="Preview" style={{ width: '50px', height: '50px', objectFit: 'cover', borderRadius: '8px', flexShrink: 0, border: '1px solid #9333ea' }} />
                    ))}
                  </div>
                )}
              </div>

              <div style={{ marginBottom: '12px' }}><label style={{ fontSize: '0.78rem', fontWeight: 'bold' }}>Tag</label><input type="text" value={newTag} onChange={(e) => setNewTag(e.target.value)} placeholder="🟢 In Stock" style={{ width: '100%', padding: '10px', borderRadius: '10px', background: 'rgba(0,0,0,0.3)', border: '1px solid rgba(255,255,255,0.15)', color: '#fff' }} /></div>
              <div style={{ marginBottom: '18px' }}><label style={{ fontSize: '0.78rem', fontWeight: 'bold' }}>Description</label><textarea value={newDesc} onChange={(e) => setNewDesc(e.target.value)} rows={2} style={{ width: '100%', padding: '10px', borderRadius: '10px', background: 'rgba(0,0,0,0.3)', border: '1px solid rgba(255,255,255,0.15)', color: '#fff' }} /></div>
              <button type="submit" style={{ width: '100%', padding: '12px', background: 'linear-gradient(135deg, #9333ea, #6b21a8)', color: '#000', border: 'none', borderRadius: '30px', fontWeight: '900', cursor: 'pointer' }}>🚀 Publish Product</button>
            </form>
          </div>
        </div>
      )}

     {/* ===== EDIT ITEM MODAL WITH COMPRESSOR & FULL IMAGE MANAGER ===== */}
      {editingProduct && (
        <div style={{ position: 'fixed', inset: 0, zIndex: 110, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '20px', background: 'rgba(0,0,0,0.75)', backdropFilter: 'blur(10px)' }} onClick={() => setEditingProduct(null)}>
          <div className="glass-card" style={{ maxWidth: '520px', width: '100%', padding: '28px', maxHeight: '90vh', overflowY: 'auto', background: isDark ? '#0d0814' : '#ffffff' }} onClick={(e) => e.stopPropagation()}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '20px' }}>
              <h3 style={{ margin: 0, fontSize: '1.2rem', fontWeight: '900', color: '#581c87' }}>✏️ Edit Product & Manage Images</h3>
              <button onClick={() => setEditingProduct(null)} style={{ background: 'none', border: 'none', color: isDark ? '#fff' : '#000', fontSize: '1.2rem', cursor: 'pointer' }}>✕</button>
            </div>
            <form onSubmit={handleSaveEditProduct}>
              <div style={{ marginBottom: '12px' }}><label style={{ fontSize: '0.78rem', fontWeight: 'bold' }}>Title</label><input type="text" value={editTitle} onChange={(e) => setEditTitle(e.target.value)} required style={{ width: '100%', padding: '10px', borderRadius: '10px', background: 'rgba(0,0,0,0.3)', border: '1px solid rgba(255,255,255,0.15)', color: '#fff' }} /></div>
              <div style={{ marginBottom: '12px' }}><label style={{ fontSize: '0.78rem', fontWeight: 'bold' }}>Category</label><select value={editCategory} onChange={(e) => setEditCategory(e.target.value)} style={{ width: '100%', padding: '10px', borderRadius: '10px', background: '#050308', border: '1px solid rgba(255,255,255,0.15)', color: '#fff' }}>{categories.filter(c => c !== 'All').map(c => <option key={c} value={c}>{c}</option>)}</select></div>
              <div style={{ display: 'flex', gap: '10px', marginBottom: '12px' }}>
                <div style={{ flex: 1 }}><label style={{ fontSize: '0.78rem', fontWeight: 'bold' }}>Actual Price</label><input type="number" value={editPrice} onChange={(e) => setEditPrice(e.target.value)} required style={{ width: '100%', padding: '10px', borderRadius: '10px', background: 'rgba(0,0,0,0.3)', border: '1px solid rgba(255,255,255,0.15)', color: '#fff' }} /></div>
                <div style={{ flex: 1 }}><label style={{ fontSize: '0.78rem', fontWeight: 'bold' }}>Fake Price</label><input type="number" value={editOriginalPrice} onChange={(e) => setEditOriginalPrice(e.target.value)} style={{ width: '100%', padding: '10px', borderRadius: '10px', background: 'rgba(0,0,0,0.3)', border: '1px solid rgba(255,255,255,0.15)', color: '#fff' }} /></div>
              </div>
              
              {/* IMAGE COMPRESSION LEVEL CONTROLLER */}
              <div style={{ marginBottom: '14px', background: 'rgba(107,33,168,0.08)', padding: '10px', borderRadius: '12px', border: '1px solid rgba(107,33,168,0.2)' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '4px' }}>
                  <label style={{ fontSize: '0.78rem', fontWeight: 'bold', color: '#9333ea' }}>⚡ Image Compressor Quality</label>
                  <span style={{ fontSize: '0.75rem', fontWeight: '900', color: '#fff' }}>{Math.round(compressionQuality * 100)}% Quality</span>
                </div>
                <input 
                  type="range" 
                  min="0.3" 
                  max="0.95" 
                  step="0.05" 
                  value={compressionQuality} 
                  onChange={(e) => setCompressionQuality(parseFloat(e.target.value))} 
                  style={{ width: '100%', accentColor: '#9333ea', cursor: 'pointer' }} 
                />
                <span style={{ fontSize: '0.68rem', color: '#94a3b8' }}>Lower quality = smaller file size & faster loading speeds.</span>
              </div>

              {/* Multi-Image Edit & Removal Manager */}
              <div style={{ marginBottom: '14px' }}>
                <label style={{ fontSize: '0.78rem', fontWeight: 'bold', display: 'block', marginBottom: '4px' }}>📷 Update & Manage Color Variant Images (Tap ✕ to remove)</label>
                <input type="file" accept="image/*" multiple onChange={(e) => handleMultipleFilesChange(e, setEditImagesList)} style={{ width: '100%', padding: '8px', borderRadius: '10px', background: 'rgba(255,255,255,0.06)', border: '1px dashed #581c87', color: '#fff', marginBottom: '10px' }} />
                
                {editImagesList.length > 0 ? (
                  <div style={{ display: 'flex', gap: '8px', overflowX: 'auto', paddingBottom: '4px' }}>
                    {editImagesList.map((imgUrl, idx) => (
                      <div key={idx} style={{ position: 'relative', width: '70px', height: '70px', flexShrink: 0, borderRadius: '8px', overflow: 'hidden', border: '1px solid #581c87', background: '#000' }}>
                        <img src={imgUrl} alt={`Variant ${idx + 1}`} style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                        <button 
                          type="button" 
                          onClick={() => {
                            setEditImagesList(prev => prev.filter((_, i) => i !== idx));
                          }} 
                          style={{ position: 'absolute', top: '2px', right: '2px', background: 'rgba(88, 28, 135, 0.9)', color: '#fff', border: 'none', borderRadius: '50%', width: '20px', height: '20px', fontSize: '0.7rem', fontWeight: 'bold', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center' }}
                          title="Remove image"
                        >
                          ✕
                        </button>
                        <span style={{ position: 'absolute', bottom: '2px', left: '2px', background: 'rgba(0,0,0,0.7)', color: '#fff', fontSize: '0.55rem', padding: '1px 3px', borderRadius: '4px' }}>Img {idx + 1}</span>
                      </div>
                    ))}
                  </div>
                ) : (
                  <p style={{ fontSize: '0.75rem', color: '#6b21a8' }}>⚠️ At least one image is recommended.</p>
                )}
              </div>

              <div style={{ marginBottom: '12px' }}><label style={{ fontSize: '0.78rem', fontWeight: 'bold' }}>Tag</label><input type="text" value={editTag} onChange={(e) => setEditTag(e.target.value)} style={{ width: '100%', padding: '10px', borderRadius: '10px', background: 'rgba(0,0,0,0.3)', border: '1px solid rgba(255,255,255,0.15)', color: '#fff' }} /></div>
              <div style={{ marginBottom: '18px' }}><label style={{ fontSize: '0.78rem', fontWeight: 'bold' }}>Description</label><textarea value={editDesc} onChange={(e) => setEditDesc(e.target.value)} rows={2} style={{ width: '100%', padding: '10px', borderRadius: '10px', background: 'rgba(0,0,0,0.3)', border: '1px solid rgba(255,255,255,0.15)', color: '#fff' }} /></div>
              <button type="submit" style={{ width: '100%', padding: '12px', background: 'linear-gradient(135deg, #581c87, #3b0764)', color: '#fff', border: 'none', borderRadius: '30px', fontWeight: '900', cursor: 'pointer' }}>💾 Save & Compress Changes</button>
            </form>
          </div>
        </div>
      )}

     {/* ===== COLOR VARIANT MINI VIEWER MODAL ===== */}
      {viewingProductImages && (
        <div style={{ position: 'fixed', inset: 0, zIndex: 130, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '20px', background: 'rgba(0,0,0,0.85)', backdropFilter: 'blur(12px)' }} onClick={() => setViewingProductImages(null)}>
          <div className="glass-card" style={{ maxWidth: '480px', width: '100%', padding: '24px', background: isDark ? '#0d0814' : '#ffffff', maxHeight: '85vh', overflowY: 'auto' }} onClick={(e) => e.stopPropagation()}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px' }}>
              <div>
                <h3 style={{ margin: 0, fontSize: '1.1rem', fontWeight: '900', color: '#9333ea' }}>🎨 Color Variants</h3>
                <span style={{ fontSize: '0.75rem', color: '#94a3b8' }}>Tap any color to add to cart</span>
              </div>
              <button onClick={() => setViewingProductImages(null)} style={{ background: 'none', border: 'none', color: isDark ? '#fff' : '#000', fontSize: '1.2rem', cursor: 'pointer' }}>✕</button>
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, 1fr)', gap: '12px' }}>
              {viewingProductImages.map((imgUrl, idx) => (
                <div 
                  key={idx} 
                  onClick={() => {
                    const parentProduct = products.find(p => p.images && p.images.includes(imgUrl));
                    if (parentProduct) {
                      addToCart(parentProduct, imgUrl, idx + 1);
                      setViewingProductImages(null);
                    }
                  }}
                  style={{ position: 'relative', borderRadius: '14px', overflow: 'hidden', border: '2px solid rgba(107,33,168,0.4)', background: '#000', height: '160px', cursor: 'pointer' }}
                  title="Click to add this color variant to cart"
                >
                  <img src={imgUrl} alt={`Color Variant ${idx + 1}`} style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                  <div style={{ position: 'absolute', bottom: '6px', left: '6px', background: 'rgba(0,0,0,0.85)', color: '#9333ea', fontSize: '0.7rem', fontWeight: '900', padding: '3px 8px', borderRadius: '6px' }}>
                    Image {idx + 1} (Tap to Buy)
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* ===== FLOATING ACTION BUTTONS (SHARE & CHATBOT) ===== */}
      <div style={{ position: 'fixed', bottom: '20px', right: '20px', zIndex: 90, display: 'flex', flexDirection: 'column', gap: '12px' }}>
        <button 
          onClick={() => {
            if (navigator.share) {
              navigator.share({ title: settings.storeName, text: settings.storeTagline, url: window.location.href });
            } else {
              navigator.clipboard.writeText(window.location.href);
              alert('Store link copied to clipboard!');
            }
          }}
          style={{ width: '50px', height: '50px', borderRadius: '50%', background: 'rgba(255,255,255,0.1)', backdropFilter: 'blur(8px)', border: '1px solid rgba(255,255,255,0.2)', color: '#fff', fontSize: '1.2rem', display: 'flex', alignItems: 'center', justifyContent: 'center', cursor: 'pointer', boxShadow: '0 4px 15px rgba(0,0,0,0.3)' }}
          title="Share Store"
        >
          🔗
        </button>

        <button 
          onClick={() => setIsChatOpen(true)}
          style={{ width: '55px', height: '55px', borderRadius: '50%', background: 'linear-gradient(135deg, #581c87, #9333ea)', color: '#fff', fontSize: '1.5rem', display: 'flex', alignItems: 'center', justifyContent: 'center', cursor: 'pointer', boxShadow: '0 4px 20px rgba(88,28,135,0.4)' }}
          title="Darling Chatbot"
        >
          💬
        </button>
      </div>

      {/* ===== READ REVIEWS MODAL ===== */}
      {viewingReviewProductId !== null && (
        <div style={{ position: 'fixed', inset: 0, zIndex: 155, background: 'rgba(0,0,0,0.8)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '20px' }}>
          <div className="glass-card" style={{ background: '#0d0814', padding: '24px', borderRadius: '12px', maxWidth: '500px', width: '100%', maxHeight: '80vh', display: 'flex', flexDirection: 'column' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px' }}>
              <h3 style={{ margin: 0, color: '#9333ea' }}>Customer Reviews</h3>
              <button onClick={() => setViewingReviewProductId(null)} style={{ background: 'none', border: 'none', color: '#fff', fontSize: '1.2rem', cursor: 'pointer' }}>✕</button>
            </div>
            
            <div style={{ flex: 1, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: '12px', paddingRight: '4px' }}>
              {(!reviews[viewingReviewProductId] || reviews[viewingReviewProductId].length === 0) ? (
                <p style={{ color: '#94a3b8', fontSize: '0.85rem' }}>No reviews yet.</p>
              ) : (
                reviews[viewingReviewProductId].map((r: any, idx: number) => (
                  <div key={idx} style={{ background: 'rgba(255,255,255,0.05)', padding: '12px', borderRadius: '8px', border: '1px solid rgba(255,255,255,0.1)' }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '6px' }}>
                      <span style={{ fontSize: '0.75rem', fontWeight: 'bold', color: '#cbd5e1' }}>{r.user_email.split('@')[0]}***</span>
                      <span style={{ color: '#9333ea', fontSize: '0.8rem' }}>{'★'.repeat(r.rating)}</span>
                    </div>
                    <p style={{ fontSize: '0.85rem', color: '#fff', margin: 0, lineHeight: '1.4' }}>{r.comment}</p>
                    <div style={{ fontSize: '0.65rem', color: '#64748b', marginTop: '6px', textAlign: 'right' }}>
                      {new Date(r.created_at).toLocaleDateString()}
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}

      {/* ===== REVIEW MODAL ===== */}
      {showReviewModal && (
        <div style={{ position: 'fixed', inset: 0, zIndex: 150, background: 'rgba(0,0,0,0.8)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
          <div className="glass-card" style={{ background: '#0d0814', padding: '24px', borderRadius: '12px', maxWidth: '400px', width: '100%' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px' }}>
              <h3 style={{ margin: 0, color: '#9333ea' }}>Leave a Review</h3>
              <button onClick={() => setShowReviewModal(false)} style={{ background: 'none', border: 'none', color: '#fff', fontSize: '1.2rem', cursor: 'pointer' }}>✕</button>
            </div>
            
            <select value={newRating} onChange={e => setNewRating(Number(e.target.value))} style={{ width: '100%', padding: '10px', borderRadius: '10px', background: 'rgba(0,0,0,0.3)', border: '1px solid rgba(255,255,255,0.15)', color: '#fff' }}>
              {[5,4,3,2,1].map(r => <option key={r} value={r}>{r} Star{r>1?'s':''}</option>)}
            </select>
            
            <textarea value={newComment} onChange={e => setNewComment(e.target.value)} placeholder="Your comment..." rows={3} style={{ width: '100%', marginTop: '12px', padding: '10px', borderRadius: '10px', background: 'rgba(0,0,0,0.3)', border: '1px solid rgba(255,255,255,0.15)', color: '#fff' }} />
            
            <button onClick={async () => {
              if (reviewProductId && currentUser) {
                await supabase.from('reviews').insert({ product_id: reviewProductId, user_email: currentUser.email, rating: newRating, comment: newComment });
                // Refresh reviews locally
                const { data: newRev } = await supabase.from('reviews').select('*');
                if (newRev) {
                  const grouped: any = {};
                  newRev.forEach((r: any) => {
                    if (!grouped[r.product_id]) grouped[r.product_id] = [];
                    grouped[r.product_id].push(r);
                  });
                  setReviews(grouped);
                }
                setShowReviewModal(false);
                setNewComment('');
              }
            }} style={{ background: '#581c87', color: '#fff', border: 'none', padding: '12px', borderRadius: '8px', marginTop: '12px', width: '100%', fontWeight: 'bold', cursor: 'pointer' }}>
              Submit Review
            </button>
          </div>
        </div>
      )}

      {/* ===== DARLING CHATBOT MODAL ===== */}
      {isChatOpen && (
        <div style={{ position: 'fixed', bottom: '90px', right: '20px', zIndex: 100, width: '340px', maxWidth: 'calc(100vw - 40px)', height: '420px', background: isDark ? '#0d0814' : '#ffffff', borderRadius: '20px', boxShadow: '0 10px 40px rgba(0,0,0,0.6)', border: '1px solid rgba(107,33,168,0.3)', display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
          <div style={{ background: 'linear-gradient(135deg, #581c87, #9333ea)', padding: '14px', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <div style={{ fontWeight: '900', color: '#fff', display: 'flex', alignItems: 'center', gap: '8px' }}>
              <span style={{ fontSize: '1.2rem' }}>🤖</span> Darling Chatbot
            </div>
            <button onClick={() => setIsChatOpen(false)} style={{ background: 'none', border: 'none', color: '#fff', fontSize: '1.2rem', cursor: 'pointer' }}>✕</button>
          </div>
          
          <div style={{ flex: 1, padding: '14px', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: '12px', background: 'rgba(0,0,0,0.2)' }}>
            {chatMessages.map((msg, i) => (
              <div key={i} style={{ alignSelf: msg.role === 'user' ? 'flex-end' : 'flex-start', background: msg.role === 'user' ? '#9333ea' : 'rgba(255,255,255,0.1)', color: msg.role === 'user' ? '#000' : '#fff', padding: '10px 14px', borderRadius: '14px', maxWidth: '85%', fontSize: '0.85rem', lineHeight: '1.4' }}>
                {msg.content}
              </div>
            ))}
          </div>

          <div style={{ padding: '12px', borderTop: '1px solid rgba(255,255,255,0.1)', display: 'flex', gap: '8px', background: 'rgba(255,255,255,0.02)' }}>
            <input 
              value={chatInput} 
              onChange={(e) => setChatInput(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') handleSendMessage(); }}
              placeholder="Ask me anything..." 
              style={{ flex: 1, padding: '10px 14px', borderRadius: '20px', border: 'none', background: 'rgba(255,255,255,0.1)', color: '#fff', outline: 'none', fontSize: '0.85rem' }}
            />
            <button 
              onClick={handleSendMessage}
              style={{ background: '#581c87', color: '#fff', border: 'none', padding: '0 16px', borderRadius: '20px', fontWeight: 'bold', cursor: 'pointer', fontSize: '0.85rem' }}
            >
              Send
            </button>
          </div>
        </div>
      )}

      {/* ===== ADMIN REAL-TIME PURCHASE TOAST ===== */}
      {isUserAdmin && liveOrderToast && (
        <div style={{ position: 'fixed', top: '76px', right: '16px', zIndex: 1300, maxWidth: '340px', background: '#0d0814', border: '1px solid #9333ea', borderRadius: '14px', padding: '12px 14px', boxShadow: '0 10px 30px rgba(88,28,135,0.45)', color: '#fff' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '4px' }}>
            <span style={{ fontSize: '0.78rem', fontWeight: '900', color: '#9333ea' }}>🔔 NEW PURCHASE ALERT</span>
            <button type="button" onClick={() => setLiveOrderToast(null)} style={{ background: 'none', border: 'none', color: '#94a3b8', cursor: 'pointer', fontSize: '0.9rem' }}>✕</button>
          </div>
          <div style={{ fontSize: '0.8rem', fontWeight: '700' }}>{liveOrderToast.email || liveOrderToast.customer_name}</div>
          <div style={{ fontSize: '0.75rem', color: '#cbd5e1', marginTop: '2px' }}>{liveOrderToast.service}</div>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: '8px' }}>
            <strong style={{ color: '#9333ea', fontSize: '0.85rem' }}>{settings.currencySymbol}{Number(liveOrderToast.price || 0).toLocaleString()}</strong>
            <button
              type="button"
              onClick={() => {
                markOrderSeen(liveOrderToast.id);
                setLiveOrderToast(null);
                setIsNotifModalOpen(true);
              }}
              style={{ background: '#581c87', color: '#fff', border: 'none', borderRadius: '8px', padding: '4px 10px', fontSize: '0.72rem', fontWeight: '800', cursor: 'pointer' }}
            >
              View
            </button>
          </div>
        </div>
      )}

      {/* ===== ADMIN PURCHASE NOTIFICATIONS MODAL ===== */}
      {isNotifModalOpen && isUserAdmin && (
        <div style={{ position: 'fixed', inset: 0, zIndex: 1250, background: 'rgba(0,0,0,0.85)', backdropFilter: 'blur(8px)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '16px' }}>
          <div className="glass-card" style={{ width: '100%', maxWidth: '480px', maxHeight: '85vh', overflowY: 'auto', padding: '22px', background: '#0d0814', border: '1px solid #581c87' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '12px' }}>
              <h3 style={{ margin: 0, fontSize: '1.1rem', fontWeight: '900', color: '#9333ea' }}>🔔 Purchase Notifications ({unreadOrders.length} Unread)</h3>
              <button type="button" onClick={() => setIsNotifModalOpen(false)} style={{ background: 'none', border: 'none', color: '#fff', fontSize: '1.2rem', cursor: 'pointer' }}>✕</button>
            </div>

            {unreadOrders.length > 0 && (
              <button
                type="button"
                onClick={markAllOrdersSeen}
                style={{ width: '100%', marginBottom: '12px', padding: '8px', borderRadius: '8px', background: '#3b0764', color: '#fff', border: '1px solid #581c87', fontSize: '0.78rem', fontWeight: '800', cursor: 'pointer' }}
              >
                ✓ Mark All as Read
              </button>
            )}

            {storeOrders.length === 0 ? (
              <p style={{ fontSize: '0.85rem', color: '#94a3b8', textAlign: 'center', margin: '20px 0' }}>No purchase notifications yet.</p>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
                {storeOrders.slice(0, 25).map((ord) => {
                  const isUnread = !seenOrderIds.includes(String(ord.id));
                  return (
                    <div key={ord.id} style={{ padding: '12px', borderRadius: '12px', background: isUnread ? 'rgba(88,28,135,0.22)' : 'rgba(255,255,255,0.03)', border: isUnread ? '1px solid #9333ea' : '1px solid rgba(255,255,255,0.08)' }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '8px' }}>
                        <span style={{ fontSize: '0.8rem', fontWeight: '900', color: '#fff' }}>{ord.email || ord.customer_name || 'Customer'}</span>
                        {isUnread && <span style={{ fontSize: '0.65rem', fontWeight: '900', background: '#581c87', color: '#fff', padding: '2px 7px', borderRadius: '999px' }}>NEW</span>}
                      </div>
                      <div style={{ fontSize: '0.78rem', color: '#cbd5e1', marginTop: '4px' }}>{ord.service || 'Order items'}</div>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: '8px', fontSize: '0.74rem', color: '#94a3b8' }}>
                        <span>{new Date(ord.timestamp || ord.created_at).toLocaleString()}</span>
                        <strong style={{ color: '#9333ea', fontSize: '0.85rem' }}>{settings.currencySymbol}{Number(ord.price || ord.grand_total || 0).toLocaleString()}</strong>
                      </div>
                      {isUnread && (
                        <button
                          type="button"
                          onClick={() => markOrderSeen(ord.id)}
                          style={{ marginTop: '8px', background: 'rgba(5,3,8,0.8)', color: '#fff', border: '1px solid #581c87', borderRadius: '6px', padding: '4px 10px', fontSize: '0.7rem', fontWeight: '800', cursor: 'pointer' }}
                        >
                          ✓ Mark Read
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      )}

      {/* ===== SMART AI BULK & WHATSAPP UPLOADER MODAL (ADMIN ONLY) ===== */}
      {isBulkOpen && isUserAdmin && (
        <div style={{ position: 'fixed', inset: 0, zIndex: 1260, background: 'rgba(0,0,0,0.88)', backdropFilter: 'blur(10px)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '14px' }}>
          <div className="glass-card" style={{ width: '100%', maxWidth: '860px', maxHeight: '92vh', overflowY: 'auto', padding: '22px', background: '#0d0814', border: '1px solid #9333ea' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '14px' }}>
              <div>
                <h3 style={{ margin: 0, fontSize: '1.15rem', fontWeight: '900', color: '#9333ea' }}>⚡ Smart AI Bulk & WhatsApp Uploader</h3>
                <p style={{ margin: '4px 0 0 0', fontSize: '0.76rem', color: '#94a3b8' }}>Load WhatsApp photos (+ optional _chat.txt export), mark items, auto-group similar colors, and let AI fix group Naira prices + cancelled higher prices.</p>
              </div>
              <button type="button" onClick={() => setIsBulkOpen(false)} style={{ background: 'none', border: 'none', color: '#fff', fontSize: '1.3rem', cursor: 'pointer' }}>✕</button>
            </div>

            {/* Step 1: Load WhatsApp Media & Chat */}
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: '10px', marginBottom: '14px', padding: '12px', borderRadius: '12px', background: 'rgba(88,28,135,0.16)', border: '1px solid rgba(147,51,234,0.35)' }}>
              <div>
                <label style={{ fontSize: '0.74rem', fontWeight: '800', color: '#fff', display: 'block', marginBottom: '6px' }}>1. Select Product Photos (WhatsApp / Gallery)</label>
                <input type="file" accept="image/*" multiple onChange={handleBulkFilesSelect} style={{ width: '100%', fontSize: '0.75rem', color: '#cbd5e1' }} />
              </div>
              <div>
                <label style={{ fontSize: '0.74rem', fontWeight: '800', color: '#fff', display: 'block', marginBottom: '6px' }}>2. Optional: WhatsApp _chat.txt Export</label>
                <input type="file" accept=".txt" onChange={handleWhatsAppChatUpload} style={{ width: '100%', fontSize: '0.75rem', color: '#cbd5e1' }} />
              </div>
            </div>

            {/* Toolbar: Mark, AI Group by Color, Group Price, Smart AI Fix */}
            {bulkItems.length > 0 && (
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '8px', alignItems: 'center', marginBottom: '14px', padding: '10px', borderRadius: '12px', background: 'rgba(0,0,0,0.45)', border: '1px solid rgba(255,255,255,0.08)' }}>
                <button type="button" onClick={() => setBulkItems(prev => prev.map(i => ({ ...i, selected: !prev.every(p => p.selected) })))} style={{ padding: '6px 10px', borderRadius: '8px', background: '#1e1030', color: '#fff', border: '1px solid #581c87', fontSize: '0.72rem', fontWeight: '800', cursor: 'pointer' }}>
                  ☑️ {bulkItems.every(i => i.selected) ? 'Unmark All' : 'Mark All'}
                </button>
                <button type="button" onClick={handleAutoGroupSimilarByColor} style={{ padding: '6px 10px', borderRadius: '8px', background: '#581c87', color: '#fff', border: 'none', fontSize: '0.72rem', fontWeight: '800', cursor: 'pointer' }}>
                  🧠 AI Sort & Group Similar (Colors)
                </button>
                <button type="button" onClick={handleGroupMarkedTogether} style={{ padding: '6px 10px', borderRadius: '8px', background: '#3b0764', color: '#fff', border: '1px solid #9333ea', fontSize: '0.72rem', fontWeight: '800', cursor: 'pointer' }}>
                  🎨 Group Marked as Color Variants
                </button>
                <button type="button" onClick={handleSeparateMarked} style={{ padding: '6px 10px', borderRadius: '8px', background: 'rgba(255,255,255,0.08)', color: '#fff', border: 'none', fontSize: '0.72rem', fontWeight: '800', cursor: 'pointer' }}>
                  ✂️ Separate Marked
                </button>

                <div style={{ display: 'flex', alignItems: 'center', gap: '6px', marginLeft: 'auto', flexWrap: 'wrap' }}>
                  <input
                    type="number"
                    value={bulkGroupPrice}
                    onChange={(e) => setBulkGroupPrice(e.target.value)}
                    placeholder="Group ₦ Price"
                    style={{ width: '105px', padding: '6px 8px', borderRadius: '8px', background: '#050308', border: '1px solid #581c87', color: '#fff', fontSize: '0.74rem' }}
                  />
                  <button type="button" onClick={handleApplyGroupPriceToMarked} style={{ padding: '6px 10px', borderRadius: '8px', background: '#581c87', color: '#fff', border: 'none', fontSize: '0.72rem', fontWeight: '800', cursor: 'pointer' }}>
                    💰 Set Price
                  </button>
                  <label style={{ fontSize: '0.7rem', color: '#cbd5e1' }}>Fake +%</label>
                  <input
                    type="number"
                    min={5}
                    max={100}
                    value={bulkMarkupPercent}
                    onChange={(e) => setBulkMarkupPercent(Number(e.target.value) || 25)}
                    style={{ width: '52px', padding: '6px', borderRadius: '8px', background: '#050308', border: '1px solid rgba(255,255,255,0.15)', color: '#fff', fontSize: '0.74rem' }}
                  />
                  <button type="button" disabled={isBulkAiLoading} onClick={handleSmartAiFixMarked} style={{ padding: '6px 12px', borderRadius: '8px', background: 'linear-gradient(135deg, #9333ea, #581c87)', color: '#fff', border: 'none', fontSize: '0.74rem', fontWeight: '900', cursor: 'pointer' }}>
                    {isBulkAiLoading ? '⏳ Fixing...' : '✨ Smart AI Fix Prices'}
                  </button>
                </div>
              </div>
            )}

            {bulkStatus && (
              <div style={{ marginBottom: '12px', padding: '8px 12px', borderRadius: '8px', background: 'rgba(88,28,135,0.25)', border: '1px solid #581c87', fontSize: '0.78rem', color: '#e9d5ff', fontWeight: '700' }}>
                {bulkStatus}
              </div>
            )}

            {/* Grouped Preview & Marking Grid */}
            {bulkItems.length > 0 && (() => {
              const groupsMap: Record<string, BulkPhotoItem[]> = {};
              bulkItems.forEach(item => {
                if (!groupsMap[item.groupId]) groupsMap[item.groupId] = [];
                groupsMap[item.groupId].push(item);
              });
              const groupEntries = Object.entries(groupsMap);
              const markedGroupCount = groupEntries.filter(([, items]) => items.some(i => i.selected)).length;

              return (
                <>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '12px', maxHeight: '420px', overflowY: 'auto', paddingRight: '4px' }}>
                    {groupEntries.map(([gid, items], gIdx) => {
                      const allSelected = items.every(i => i.selected);
                      const head = items[0];
                      return (
                        <div key={gid} style={{ padding: '12px', borderRadius: '14px', background: allSelected ? 'rgba(88,28,135,0.18)' : 'rgba(255,255,255,0.03)', border: allSelected ? '1px solid #9333ea' : '1px solid rgba(255,255,255,0.08)' }}>
                          <div style={{ display: 'flex', gap: '10px', flexWrap: 'wrap', alignItems: 'center', marginBottom: '10px' }}>
                            <span style={{ fontSize: '0.7rem', fontWeight: '900', background: '#581c87', color: '#fff', padding: '2px 8px', borderRadius: '999px' }}>
                              Product #{gIdx + 1} • {items.length} Color{items.length > 1 ? 's' : ''}
                            </span>
                            {items.map(item => (
                              <label key={item.id} style={{ position: 'relative', display: 'inline-block', cursor: 'pointer' }}>
                                <img src={item.dataUrl} alt={item.filename} style={{ width: '56px', height: '56px', objectFit: 'cover', borderRadius: '8px', border: item.selected ? '2px solid #9333ea' : '1px solid rgba(255,255,255,0.2)', opacity: item.selected ? 1 : 0.45 }} />
                                <input
                                  type="checkbox"
                                  checked={item.selected}
                                  onChange={() => setBulkItems(prev => prev.map(p => p.id === item.id ? { ...p, selected: !p.selected } : p))}
                                  style={{ position: 'absolute', top: '2px', left: '2px', accentColor: '#9333ea' }}
                                />
                                <span style={{ position: 'absolute', bottom: '2px', left: '2px', right: '2px', background: 'rgba(0,0,0,0.75)', color: '#fff', fontSize: '0.55rem', textAlign: 'center', borderRadius: '4px', padding: '1px 2px' }}>
                                  {item.colorLabel}
                                </span>
                              </label>
                            ))}
                          </div>

                          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: '8px' }}>
                            <input
                              type="text"
                              value={head.title}
                              onChange={(e) => setBulkItems(prev => prev.map(p => p.groupId === gid ? { ...p, title: e.target.value } : p))}
                              placeholder="Product Title"
                              style={{ padding: '7px 10px', borderRadius: '8px', background: '#050308', border: '1px solid rgba(255,255,255,0.15)', color: '#fff', fontSize: '0.8rem' }}
                            />
                            <select
                              value={head.category}
                              onChange={(e) => setBulkItems(prev => prev.map(p => p.groupId === gid ? { ...p, category: e.target.value } : p))}
                              style={{ padding: '7px 10px', borderRadius: '8px', background: '#050308', border: '1px solid rgba(255,255,255,0.15)', color: '#fff', fontSize: '0.78rem' }}
                            >
                              {categories.filter(c => c !== 'All').map(c => <option key={c} value={c}>{c}</option>)}
                            </select>
                            <input
                              type="number"
                              value={head.price}
                              onChange={(e) => {
                                const val = e.target.value;
                                const fake = val ? String(Math.ceil((Number(val) * (1 + bulkMarkupPercent / 100)) / 500) * 500) : '';
                                setBulkItems(prev => prev.map(p => p.groupId === gid ? { ...p, price: val, originalPrice: fake } : p));
                              }}
                              placeholder="Price (₦)"
                              style={{ padding: '7px 10px', borderRadius: '8px', background: '#050308', border: '1px solid #581c87', color: '#fff', fontSize: '0.8rem' }}
                            />
                            <input
                              type="number"
                              value={head.originalPrice}
                              onChange={(e) => setBulkItems(prev => prev.map(p => p.groupId === gid ? { ...p, originalPrice: e.target.value } : p))}
                              placeholder="Cancelled Higher ₦"
                              style={{ padding: '7px 10px', borderRadius: '8px', background: '#050308', border: '1px solid rgba(255,255,255,0.15)', color: '#94a3b8', fontSize: '0.8rem', textDecoration: 'line-through' }}
                            />
                          </div>
                        </div>
                      );
                    })}
                  </div>

                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: '14px', gap: '10px', flexWrap: 'wrap' }}>
                    <button type="button" onClick={() => setBulkItems([])} style={{ padding: '10px 16px', borderRadius: '10px', background: 'rgba(255,255,255,0.08)', color: '#fff', border: 'none', fontWeight: '800', fontSize: '0.8rem', cursor: 'pointer' }}>
                      🗑️ Clear All
                    </button>
                    <button
                      type="button"
                      disabled={isBulkPublishing || markedGroupCount === 0}
                      onClick={handlePublishBulkItems}
                      style={{ flex: 1, minWidth: '220px', padding: '12px', borderRadius: '12px', background: 'linear-gradient(135deg, #581c87, #9333ea)', color: '#fff', border: 'none', fontWeight: '900', fontSize: '0.9rem', cursor: isBulkPublishing ? 'wait' : 'pointer', opacity: markedGroupCount === 0 ? 0.5 : 1 }}
                    >
                      {isBulkPublishing ? '🚀 Uploading to Store...' : `🚀 Upload ${markedGroupCount} Marked Product${markedGroupCount === 1 ? '' : 's'}`}
                    </button>
                  </div>
                </>
              );
            })()}
          </div>
        </div>
      )}

      {/* ===== ADMIN BILLBOARD AD MANAGER MODAL ===== */}
      {isBillboardModalOpen && currentUser?.role === 'admin' && (
        <div style={{ position: 'fixed', inset: 0, zIndex: 1200, background: 'rgba(0,0,0,0.85)', backdropFilter: 'blur(8px)', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '16px' }}>
          <div className="glass-card" style={{ width: '100%', maxWidth: '500px', maxHeight: '90vh', overflowY: 'auto', padding: '22px', background: '#0d0814', border: '1px solid #581c87' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '14px' }}>
              <h3 style={{ margin: 0, fontSize: '1.1rem', fontWeight: '900', color: '#9333ea' }}>📢 Manage Billboard Ads ({billboardAds.length}/4)</h3>
              <button type="button" onClick={() => setIsBillboardModalOpen(false)} style={{ background: 'none', border: 'none', color: '#fff', fontSize: '1.3rem', cursor: 'pointer' }}>✕</button>
            </div>

            {billboardAds.length > 0 && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '10px', marginBottom: '18px' }}>
                {billboardAds.map((ad, idx) => (
                  <div key={ad.id} style={{ display: 'flex', alignItems: 'center', gap: '10px', background: 'rgba(5,3,8,0.8)', padding: '8px', borderRadius: '12px', border: '1px solid rgba(88,28,135,0.4)' }}>
                    <img src={ad.image} alt={ad.title || `Ad ${idx + 1}`} style={{ width: '64px', height: '44px', objectFit: 'cover', borderRadius: '8px' }} />
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ fontSize: '0.82rem', fontWeight: '800', color: '#fff', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                        {ad.title || `Billboard Ad #${idx + 1}`}
                      </div>
                      {ad.subtitle && (
                        <div style={{ fontSize: '0.72rem', color: '#94a3b8', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{ad.subtitle}</div>
                      )}
                    </div>
                    <button
                      type="button"
                      disabled={isSavingBillboard}
                      onClick={() => handleDeleteBillboardAd(ad.id)}
                      style={{ background: '#3b0764', color: '#fff', border: '1px solid #581c87', padding: '6px 10px', borderRadius: '8px', fontSize: '0.75rem', fontWeight: '800', cursor: 'pointer' }}
                    >
                      Delete
                    </button>
                  </div>
                ))}
              </div>
            )}

            {billboardAds.length < 4 ? (
              <form onSubmit={handleAddBillboardAd} style={{ display: 'flex', flexDirection: 'column', gap: '10px', borderTop: '1px solid rgba(255,255,255,0.1)', paddingTop: '14px' }}>
                <div style={{ fontSize: '0.82rem', fontWeight: '800', color: '#fff' }}>Upload New Ad (Auto-rotates every 1 minute)</div>
                <input
                  type="file"
                  accept="image/*"
                  required
                  onChange={async (e) => {
                    const file = e.target.files?.[0];
                    if (!file) return;
                    const compressed = await compressImageFile(file, compressionQuality);
                    setNewAdImage(compressed);
                  }}
                  style={{ width: '100%', padding: '8px', borderRadius: '8px', background: 'rgba(0,0,0,0.4)', border: '1px solid rgba(88,28,135,0.5)', color: '#fff', fontSize: '0.8rem' }}
                />
                {newAdImage && (
                  <img src={newAdImage} alt="Ad preview" style={{ width: '100%', height: '120px', objectFit: 'cover', borderRadius: '10px', border: '1px solid #581c87' }} />
                )}
                <input
                  type="text"
                  value={newAdTitle}
                  onChange={(e) => setNewAdTitle(e.target.value)}
                  placeholder="Optional Ad Headline (e.g. Weekend Mega Sale!)"
                  style={{ width: '100%', padding: '10px', borderRadius: '8px', background: 'rgba(0,0,0,0.4)', border: '1px solid rgba(255,255,255,0.15)', color: '#fff', fontSize: '0.85rem' }}
                />
                <input
                  type="text"
                  value={newAdSubtitle}
                  onChange={(e) => setNewAdSubtitle(e.target.value)}
                  placeholder="Optional Subtitle (e.g. Up to 30% off all bags)"
                  style={{ width: '100%', padding: '10px', borderRadius: '8px', background: 'rgba(0,0,0,0.4)', border: '1px solid rgba(255,255,255,0.15)', color: '#fff', fontSize: '0.85rem' }}
                />
                <button
                  type="submit"
                  disabled={isSavingBillboard}
                  style={{ width: '100%', padding: '12px', borderRadius: '10px', background: 'linear-gradient(135deg, #581c87, #3b0764)', color: '#fff', fontWeight: '900', border: 'none', cursor: 'pointer' }}
                >
                  {isSavingBillboard ? 'Uploading...' : '🚀 Publish Billboard Ad'}
                </button>
              </form>
            ) : (
              <p style={{ fontSize: '0.82rem', color: '#94a3b8', textAlign: 'center', margin: 0 }}>
                Maximum of 4 billboard ads reached. Delete an existing ad to upload a new one.
              </p>
            )}
          </div>
        </div>
      )}

            {/* ===== FOOTER ===== */}
      <footer style={{
        maxWidth: '1200px',
        margin: '40px auto 0 auto',
        padding: '20px',
        borderTop: '1px solid rgba(255,255,255,0.08)',
        textAlign: 'center'
      }}>
        <p style={{
          fontSize: '0.75rem',
          color: '#64748b',
          margin: 0,
          letterSpacing: '0.5px'
        }}>
          © {new Date().getFullYear()} {settings.storeName} • Darlingtina Jude. All Rights Reserved.
        </p>
      </footer>
    </div>
  );
}