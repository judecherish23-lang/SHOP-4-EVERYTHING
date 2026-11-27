import { NextResponse } from 'next/server';

const VALID_CATEGORIES = [
  'Fashion & Clothings',
  'Bags & Footwear',
  'Female Beauty & Perfumes',
  'Home & Garden Decor',
  'Kitchen & Appliances',
  'Electronics & Gadgets'
];

function roundNaira(val: number): number {
  if (val <= 0) return 0;
  if (val < 5000) return Math.ceil(val / 100) * 100;
  return Math.ceil(val / 500) * 500;
}

export async function POST(req: Request) {
  try {
    const { groups, markupPercent = 25 } = await req.json();
    if (!Array.isArray(groups) || groups.length === 0) {
      return NextResponse.json({ error: 'No product groups provided' }, { status: 400 });
    }

    const groqApiKey = process.env.GROQ_API_KEY || process.env.NEXT_PUBLIC_GROQ_API_KEY;

    // Deterministic fallback builder in case AI is unavailable
    const buildFallback = () =>
      groups.map((g: any, idx: number) => {
        const cleanPrice = Math.max(500, Math.round(Number(g.price) || 10000));
        const fakePrice = roundNaira(cleanPrice * (1 + Number(markupPercent) / 100));
        return {
          groupId: g.groupId,
          title: (g.title || `Quality Item ${idx + 1}`).replace(/[_-]+/g, ' ').trim(),
          category: VALID_CATEGORIES.includes(g.category) ? g.category : VALID_CATEGORIES[0],
          price: cleanPrice,
          originalPrice: fakePrice > cleanPrice ? fakePrice : cleanPrice + 2000,
          description: g.description || 'Premium quality item available in selected color variants.'
        };
      });

    if (!groqApiKey) {
      return NextResponse.json({ items: buildFallback() });
    }

    const promptPayload = groups.map((g: any) => ({
      groupId: g.groupId,
      rawTitle: g.title || '',
      whatsappText: g.caption || '',
      colorCount: g.imageCount || 1,
      rawPrice: g.price || 0,
      currentCategory: g.category || ''
    }));

    const response = await fetch('https://api.groq.com/openai/v1/chat/completions', {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${groqApiKey}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        model: 'openai/gpt-oss-20b',
        messages: [
          {
            role: 'system',
            content: `You are a smart e-commerce catalog AI for a Nigerian online store (currency: Naira ₦).
Given grouped product items (some have multiple color variants), return ONLY a valid JSON object with an "items" array.
For each item:
- "groupId": exact same groupId
- "title": clean, appealing product title (remove WhatsApp clutter, file extensions, timestamps)
- "category": MUST be one of: ${JSON.stringify(VALID_CATEGORIES)}
- "price": clean numeric Naira price (if rawPrice is given > 0, keep/normalize it cleanly; if 0, extract from whatsappText like "15k" -> 15000, otherwise estimate a realistic Naira price)
- "originalPrice": a realistic higher strikethrough price (approx ${markupPercent}% higher than price, nicely rounded to nearest 500 Naira, always > price)
- "description": short 1-sentence product description mentioning color options if colorCount > 1.`
          },
          {
            role: 'user',
            content: JSON.stringify(promptPayload)
          }
        ],
        response_format: { type: 'json_object' },
        max_tokens: 1200
      })
    });

    if (!response.ok) {
      return NextResponse.json({ items: buildFallback() });
    }

    const data = await response.json();
    const content = data?.choices?.[0]?.message?.content;
    const parsed = JSON.parse(content || '{}');
    if (Array.isArray(parsed.items)) {
      const sanitized = parsed.items.map((item: any, idx: number) => {
        const fallback = buildFallback()[idx] || {};
        const price = Number(item.price) > 0 ? Number(item.price) : fallback.price;
        const orig = Number(item.originalPrice) > price ? Number(item.originalPrice) : roundNaira(price * (1 + Number(markupPercent) / 100));
        return {
          groupId: item.groupId || fallback.groupId,
          title: item.title || fallback.title,
          category: VALID_CATEGORIES.includes(item.category) ? item.category : fallback.category,
          price,
          originalPrice: orig,
          description: item.description || fallback.description
        };
      });
      return NextResponse.json({ items: sanitized });
    }

    return NextResponse.json({ items: buildFallback() });
  } catch {
    return NextResponse.json({ error: 'Failed to process catalog items' }, { status: 500 });
  }
}
