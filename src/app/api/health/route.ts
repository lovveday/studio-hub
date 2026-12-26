export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  // Intentionally minimal. The public health check must not reveal provider
  // configuration, model names, storage state or database counts.
  return Response.json({ ok: true, time: new Date().toISOString() });
}
