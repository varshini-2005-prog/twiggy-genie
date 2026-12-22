'use client';

import { use, useEffect, useState } from 'react';
import Link from 'next/link';
import { ArrowLeft, Users, ShieldCheck, Loader2, CheckCircle2 } from 'lucide-react';

interface GroupOrderView {
  id: string;
  code: string;
  title: string;
  status: 'OPEN' | 'PLACED' | 'CLOSED';
  hostUserId: string;
  restaurantId: string | null;
  restaurantName: string | null;
  placedOrderId: string | null;
  total: number;
  items: Array<{
    id: string;
    member_name: string;
    dish_id: string;
    dish_name: string;
    quantity: number;
    unit_price: number;
    line_total: number;
    diet_snapshot: string;
    allergens_snapshot: string[];
  }>;
}

export default function GroupOrderPage({ params }: { params: Promise<{ code: string }> }) {
  const { code } = use(params);
  const [group, setGroup] = useState<GroupOrderView | null>(null);
  const [currentUserId, setCurrentUserId] = useState<string | null>(null);
  const [dishId, setDishId] = useState('');
  const [qty, setQty] = useState(1);
  const [memberName, setMemberName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = async () => {
    const [gRes, meRes] = await Promise.all([
      fetch(`/api/groups/${encodeURIComponent(code)}`),
      fetch('/api/auth/me'),
    ]);
    if (gRes.ok) {
      const data = await gRes.json();
      setGroup(data.group);
    } else {
      const err = await gRes.json().catch(() => ({ message: 'Group order not found.' }));
      setError(err.message);
    }
    if (meRes.ok) {
      const me = await meRes.json();
      setCurrentUserId(me.user?.id ?? null);
      if (!memberName && me.user?.name) setMemberName(me.user.name);
    }
  };

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [code]);

  const handleAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch(`/api/groups/${encodeURIComponent(code)}/items`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ dish_id: dishId.trim(), quantity: qty, member_name: memberName }),
      });
      const data = await res.json();
      if (!res.ok) setError(data.message ?? 'Could not add item.');
      else {
        setGroup(data.group);
        setDishId('');
        setNotice('Added with your personal diet & allergen safety check passed!');
      }
    } finally {
      setBusy(false);
    }
  };

  const handlePlace = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/groups/${encodeURIComponent(code)}/place`, {
        method: 'POST',
      });
      const data = await res.json();
      if (!res.ok) setError(data.message ?? 'Could not place group order.');
      else {
        setNotice(`Group order placed! Order ID: ${data.order_id}`);
        await load();
      }
    } finally {
      setBusy(false);
    }
  };

  const isHost = Boolean(group && currentUserId && group.hostUserId === currentUserId);

  return (
    <div className="min-h-screen bg-stone-50">
      <header className="border-b border-stone-200 bg-white">
        <div className="mx-auto max-w-2xl px-4 py-3 flex items-center justify-between">
          <Link href="/" className="inline-flex items-center gap-1.5 text-sm font-medium text-stone-700 hover:text-orange-600">
            <ArrowLeft className="h-4 w-4" /> Twiggy Genie
          </Link>
          <span className="font-mono text-xs bg-orange-50 text-orange-700 border border-orange-200 px-2 py-0.5 rounded-full">
            GROUP {code.toUpperCase()}
          </span>
        </div>
      </header>

      <main className="mx-auto max-w-2xl p-4 sm:p-6 space-y-5">
        {!group && !error && (
          <div className="py-12 flex items-center justify-center text-stone-500 text-sm gap-2">
            <Loader2 className="h-4 w-4 animate-spin" /> Loading group order…
          </div>
        )}

        {group && (
          <>
            <div className="rounded-2xl border border-stone-200 bg-white p-5 shadow-sm">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <h1 className="text-lg font-bold text-stone-900 flex items-center gap-2">
                    <Users className="h-5 w-5 text-orange-600" /> {group.title}
                  </h1>
                  <p className="text-xs text-stone-500 mt-1">
                    {group.restaurantName
                      ? `Locked to ${group.restaurantName} (${group.restaurantId})`
                      : 'First item added locks the restaurant.'}
                  </p>
                </div>
                <span className="rounded-full bg-stone-100 px-2.5 py-0.5 text-xs font-medium text-stone-700">
                  {group.status}
                </span>
              </div>

              <div className="mt-4 divide-y divide-stone-100">
                {group.items.length === 0 ? (
                  <p className="py-4 text-xs text-stone-400">No items added yet.</p>
                ) : (
                  group.items.map((item) => (
                    <div key={item.id} className="py-2.5 flex items-center justify-between text-xs">
                      <div>
                        <span className="font-semibold text-stone-900">{item.dish_name}</span>{' '}
                        <span className="text-stone-500">× {item.quantity}</span>
                        <div className="text-[11px] text-stone-400">
                          for {item.member_name} · checked {item.diet_snapshot}
                          {item.allergens_snapshot.length > 0 ? `, no ${item.allergens_snapshot.join('/')}` : ''}
                        </div>
                      </div>
                      <span className="font-semibold text-stone-800">₹{item.line_total}</span>
                    </div>
                  ))
                )}
              </div>

              <div className="mt-3 pt-3 border-t border-stone-200 flex items-center justify-between">
                <span className="text-sm font-bold text-stone-900">Group Total: ₹{group.total}</span>
                {group.status === 'OPEN' && isHost && group.items.length > 0 && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={handlePlace}
                    className="rounded-xl bg-emerald-600 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
                  >
                    Place group order (Host)
                  </button>
                )}
                {group.status === 'OPEN' && !isHost && (
                  <span className="text-xs text-stone-400">Only the host can place this order</span>
                )}
              </div>
            </div>

            {group.status === 'OPEN' && currentUserId && (
              <form onSubmit={handleAdd} className="rounded-2xl border border-stone-200 bg-white p-5 space-y-3 shadow-sm">
                <div className="flex items-center gap-2 text-sm font-semibold text-stone-900">
                  <ShieldCheck className="h-4 w-4 text-emerald-600" /> Add your item (enforces your diet &amp; allergens)
                </div>
                <div className="grid sm:grid-cols-3 gap-3">
                  <input
                    type="text"
                    required
                    value={dishId}
                    onChange={(e) => setDishId(e.target.value)}
                    placeholder="Dish ID (e.g. D0001)"
                    className="rounded-lg border border-stone-200 px-3 py-2 text-sm font-mono"
                  />
                  <input
                    type="number"
                    min={1}
                    max={20}
                    value={qty}
                    onChange={(e) => setQty(Number(e.target.value) || 1)}
                    className="rounded-lg border border-stone-200 px-3 py-2 text-sm"
                  />
                  <input
                    type="text"
                    value={memberName}
                    onChange={(e) => setMemberName(e.target.value)}
                    placeholder="Your name"
                    className="rounded-lg border border-stone-200 px-3 py-2 text-sm"
                  />
                </div>
                <button
                  type="submit"
                  disabled={busy}
                  className="rounded-xl bg-orange-600 px-4 py-2 text-xs font-semibold text-white hover:bg-orange-700 disabled:opacity-50"
                >
                  Add to group order
                </button>
              </form>
            )}

            {group.status === 'OPEN' && !currentUserId && (
              <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-xs text-amber-800">
                Please <Link href="/" className="underline font-semibold">log in or sign up</Link> so we can enforce your personal diet and allergen profile when you add items.
              </div>
            )}
          </>
        )}

        {error && (
          <div className="rounded-xl border border-red-200 bg-red-50 p-3 text-xs text-red-700">
            {error}
          </div>
        )}
        {notice && (
          <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-xs text-emerald-800 flex items-center gap-1.5">
            <CheckCircle2 className="h-4 w-4" /> {notice}
          </div>
        )}
      </main>
    </div>
  );
}
