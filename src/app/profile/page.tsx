'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { ArrowLeft, Key, Copy, Check, Loader2, Shield, MapPin } from 'lucide-react';

const CITIES = ['Bengaluru', 'Mumbai', 'Delhi', 'Hyderabad', 'Pune', 'Chennai'];
const DIETS = ['veg', 'jain', 'eggetarian', 'nonveg'] as const;
const ALLERGENS = ['peanut', 'tree_nut', 'dairy', 'gluten', 'soy', 'egg', 'shellfish', 'fish'];

export default function ProfilePage() {
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [addressText, setAddressText] = useState('');
  const [city, setCity] = useState('Bengaluru');
  const [lat, setLat] = useState(12.97);
  const [lng, setLng] = useState(77.59);
  const [locating, setLocating] = useState(false);
  const [diet, setDiet] = useState<(typeof DIETS)[number]>('veg');
  const [allergens, setAllergens] = useState<string[]>([]);
  const [defaultBudget, setDefaultBudget] = useState(500);
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [tokens, setTokens] = useState<Array<{ id: string; label: string; createdAt: string; lastUsedAt: string | null }>>([]);
  const [newToken, setNewToken] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    Promise.all([
      fetch('/api/profile').then((r) => r.json()),
      fetch('/api/tokens').then((r) => r.json()),
    ])
      .then(([pData, tData]) => {
        if (pData.profile) {
          setAddressText(pData.profile.addressText);
          setCity(pData.profile.city);
          setLat(pData.profile.lat);
          setLng(pData.profile.lng);
          setDiet(pData.profile.diet);
          setAllergens(pData.profile.allergens ?? []);
          setDefaultBudget(pData.profile.defaultBudget);
        } else {
          setError(pData.message ?? 'Please log in first.');
        }
        if (tData.tokens) setTokens(tData.tokens);
      })
      .catch(() => setError('Failed to load profile.'))
      .finally(() => setLoading(false));
  }, []);

  const toggleAllergen = (a: string) => {
    setAllergens((prev) => (prev.includes(a) ? prev.filter((x) => x !== a) : [...prev, a]));
  };

  const useCurrentLocation = () => {
    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      setError('Browser geolocation is not supported.');
      return;
    }
    setLocating(true);
    setError(null);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const nextLat = Number(pos.coords.latitude.toFixed(6));
        const nextLng = Number(pos.coords.longitude.toFixed(6));
        setLat(nextLat);
        setLng(nextLng);
        if (!addressText.trim() || addressText.endsWith('City Centre')) {
          setAddressText(`My Location (${nextLat.toFixed(4)}, ${nextLng.toFixed(4)})`);
        }
        setStatus(`Captured your GPS coordinates (${nextLat.toFixed(4)}, ${nextLng.toFixed(4)}). Click Save profile to apply.`);
        setLocating(false);
      },
      (err) => {
        setError(err.message || 'Location permission denied.');
        setLocating(false);
      },
      { enableHighAccuracy: true, timeout: 10000 }
    );
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setStatus(null);
    setError(null);
    try {
      const res = await fetch('/api/profile', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ addressText, city, lat, lng, diet, allergens, defaultBudget }),
      });
      const data = await res.json();
      if (!res.ok) setError(data.message ?? 'Failed to save.');
      else {
        setLat(data.profile.lat);
        setLng(data.profile.lng);
        setStatus('Profile saved. Guardrails now enforce these rules immediately.');
      }
    } catch {
      setError('Network error saving profile.');
    } finally {
      setSaving(false);
    }
  };

  const handleCreateToken = async () => {
    const res = await fetch('/api/tokens', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ label: 'mcp-client' }),
    });
    const data = await res.json();
    if (res.ok && data.token) {
      setNewToken(data.token);
      const list = await fetch('/api/tokens').then((r) => r.json());
      if (list.tokens) setTokens(list.tokens);
    }
  };

  const copyToken = () => {
    if (!newToken) return;
    navigator.clipboard.writeText(newToken);
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  };

  return (
    <div className="min-h-screen bg-stone-50">
      <header className="border-b border-stone-200 bg-white">
        <div className="mx-auto max-w-3xl px-4 py-3 flex items-center justify-between">
          <Link href="/" className="inline-flex items-center gap-1.5 text-sm font-medium text-stone-700 hover:text-orange-600">
            <ArrowLeft className="h-4 w-4" /> Back to Genie
          </Link>
          <span className="text-sm font-semibold text-stone-900">Safety Profile &amp; MCP Tokens</span>
        </div>
      </header>

      <main className="mx-auto max-w-3xl p-4 sm:p-6 space-y-6">
        {loading ? (
          <div className="flex items-center justify-center py-12 text-stone-500 gap-2 text-sm">
            <Loader2 className="h-4 w-4 animate-spin" /> Loading profile…
          </div>
        ) : (
          <>
            <form onSubmit={handleSave} className="rounded-2xl border border-stone-200 bg-white p-5 sm:p-6 space-y-4 shadow-sm">
              <div className="flex items-center gap-2 text-stone-900 font-semibold">
                <Shield className="h-4 w-4 text-orange-600" /> Delivery &amp; Safety Rules
              </div>

              <div className="grid sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-medium text-stone-600 mb-1">City</label>
                  <select
                    value={city}
                    onChange={(e) => setCity(e.target.value)}
                    className="w-full rounded-lg border border-stone-200 px-3 py-2 text-sm bg-white"
                  >
                    {CITIES.map((c) => (
                      <option key={c} value={c}>
                        {c}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-stone-600 mb-1">Default budget (₹)</label>
                  <input
                    type="number"
                    min={50}
                    max={50000}
                    value={defaultBudget}
                    onChange={(e) => setDefaultBudget(Number(e.target.value) || 500)}
                    className="w-full rounded-lg border border-stone-200 px-3 py-2 text-sm"
                  />
                </div>
              </div>

              <div>
                <div className="flex items-center justify-between mb-1">
                  <label className="block text-xs font-medium text-stone-600">Address</label>
                  <button
                    type="button"
                    disabled={locating}
                    onClick={useCurrentLocation}
                    className="inline-flex items-center gap-1 text-xs font-medium text-orange-600 hover:text-orange-700 disabled:opacity-50"
                  >
                    <MapPin className="h-3.5 w-3.5" />
                    {locating ? 'Locating…' : 'Use my current location'}
                  </button>
                </div>
                <input
                  type="text"
                  value={addressText}
                  onChange={(e) => setAddressText(e.target.value)}
                  className="w-full rounded-lg border border-stone-200 px-3 py-2 text-sm"
                />
              </div>

              <div className="grid grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-medium text-stone-600 mb-1">Latitude</label>
                  <input
                    type="number"
                    step="0.0001"
                    value={lat}
                    onChange={(e) => setLat(Number(e.target.value))}
                    className="w-full rounded-lg border border-stone-200 px-3 py-2 text-sm font-mono"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-stone-600 mb-1">Longitude</label>
                  <input
                    type="number"
                    step="0.0001"
                    value={lng}
                    onChange={(e) => setLng(Number(e.target.value))}
                    className="w-full rounded-lg border border-stone-200 px-3 py-2 text-sm font-mono"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-stone-600 mb-1.5">Diet</label>
                <div className="flex flex-wrap gap-2">
                  {DIETS.map((d) => (
                    <button
                      key={d}
                      type="button"
                      onClick={() => setDiet(d)}
                      className={`rounded-lg border px-3 py-1.5 text-xs font-medium capitalize transition ${
                        diet === d
                          ? 'border-orange-500 bg-orange-50 text-orange-700'
                          : 'border-stone-200 text-stone-600 hover:bg-stone-50'
                      }`}
                    >
                      {d}
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-stone-600 mb-1.5">
                  Allergens (hard-blocked in code)
                </label>
                <div className="flex flex-wrap gap-2">
                  {ALLERGENS.map((a) => {
                    const active = allergens.includes(a);
                    return (
                      <button
                        key={a}
                        type="button"
                        onClick={() => toggleAllergen(a)}
                        className={`rounded-full border px-3 py-1 text-xs font-medium transition ${
                          active
                            ? 'border-red-300 bg-red-50 text-red-700'
                            : 'border-stone-200 text-stone-600 hover:bg-stone-50'
                        }`}
                      >
                        {a.replace('_', ' ')}
                      </button>
                    );
                  })}
                </div>
              </div>

              {error && <div className="text-xs text-red-600">{error}</div>}
              {status && <div className="text-xs text-emerald-700">{status}</div>}

              <button
                type="submit"
                disabled={saving}
                className="rounded-xl bg-orange-600 px-4 py-2 text-sm font-semibold text-white hover:bg-orange-700 disabled:opacity-50"
              >
                {saving ? 'Saving…' : 'Save profile'}
              </button>
            </form>

            <section className="rounded-2xl border border-stone-200 bg-white p-5 sm:p-6 space-y-4 shadow-sm">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2 text-stone-900 font-semibold">
                  <Key className="h-4 w-4 text-orange-600" /> MCP Bearer Tokens
                </div>
                <button
                  type="button"
                  onClick={handleCreateToken}
                  className="rounded-lg bg-stone-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-stone-800"
                >
                  Generate token
                </button>
              </div>
              <p className="text-xs text-stone-500">
                Tokens are stored only as SHA-256 hashes. Use one with Claude Desktop, Cursor, or MCP Inspector at <code className="rounded bg-stone-100 px-1 py-0.5">/mcp</code>.
              </p>

              {newToken && (
                <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-3 flex items-center justify-between gap-2">
                  <code className="text-xs font-mono break-all text-emerald-900">{newToken}</code>
                  <button
                    type="button"
                    onClick={copyToken}
                    className="shrink-0 rounded-lg bg-white border border-emerald-200 px-2.5 py-1 text-xs font-medium text-emerald-700 flex items-center gap-1"
                  >
                    {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                    {copied ? 'Copied' : 'Copy'}
                  </button>
                </div>
              )}

              <div className="divide-y divide-stone-100 text-xs">
                {tokens.map((t) => (
                  <div key={t.id} className="py-2 flex items-center justify-between text-stone-600">
                    <span className="font-mono">{t.label} ({t.id.slice(0, 12)}…)</span>
                    <span className="text-stone-400">
                      {t.lastUsedAt ? `Used ${new Date(t.lastUsedAt).toLocaleString()}` : 'Never used'}
                    </span>
                  </div>
                ))}
              </div>
            </section>
          </>
        )}
      </main>
    </div>
  );
}
