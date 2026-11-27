import { NextResponse } from 'next/server';

export async function POST(req: Request) {
  try {
    const { messages, storeName, storeContext } = await req.json();

    const groqApiKey = process.env.GROQ_API_KEY || process.env.NEXT_PUBLIC_GROQ_API_KEY;
    if (!groqApiKey) {
      return NextResponse.json({ error: 'API key not configured' }, { status: 500 });
    }

    const systemPrompt = {
      role: 'system',
      content: `You are 'Darling Chatbot', the friendly, knowledgeable shopping assistant for the online store '${storeName || 'SHOP4EVERYTHING'}'. Keep your answers clear, helpful, accurate, and upbeat with emojis.
Use ONLY the live store data below to answer questions about products, prices, stock, categories, delivery fees, payment accounts, policies, broadcasts, or order tracking. Never invent products or prices that are not listed below.

${storeContext || ''}`
    };

    const response = await fetch('https://api.groq.com/openai/v1/chat/completions', {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${groqApiKey}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        model: 'openai/gpt-oss-20b',
        messages: [systemPrompt, ...messages],
        max_tokens: 700
      })
    });

    const data = await response.json();

    if (!response.ok) {
      return NextResponse.json({ error: data.error?.message || 'Error from Groq' }, { status: response.status });
    }

    return NextResponse.json({ reply: data.choices[0].message.content });
  } catch {
    return NextResponse.json({ error: 'Failed to fetch AI response' }, { status: 500 });
  }
}
