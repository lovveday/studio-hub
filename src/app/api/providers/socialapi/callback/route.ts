import { redirect } from "next/navigation";
import { getSessionUser, canManageBrand } from "@/lib/auth";
import { getBrand } from "@/lib/data";
import { refreshSocialApiProfile } from "@/lib/providers/socialapi";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const user = await getSessionUser();
  if (!user) redirect("/login");
  if (!canManageBrand(user)) redirect("/settings?provider=error&providerMessage=Only+owners+and+managers+can+connect+accounts.");
  const url = new URL(request.url);
  const brandId = url.searchParams.get("state") || url.searchParams.get("brand_id") || "";
  const brand = brandId ? getBrand(brandId) : undefined;
  if (!brand) {
    redirect("/settings?provider=error&providerMessage=SocialAPI+returned+an+unknown+brand.");
  }
  try {
    await refreshSocialApiProfile(brand.id);
  } catch (error) {
    redirect(`/settings?provider=error&providerMessage=${encodeURIComponent((error as Error).message)}`);
  }
  // redirect() throws NEXT_REDIRECT; keep it outside the refresh try/catch.
  redirect("/settings?provider=connected&providerMessage=SocialAPI+accounts+refreshed.");
}
