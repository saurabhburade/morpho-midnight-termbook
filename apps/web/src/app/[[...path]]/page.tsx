import { notFound } from "next/navigation";
import { Suspense } from "react";
import { Terminal } from "../terminal";

export default async function Page({
  params,
}: {
  params: Promise<{ path?: string[] }>;
}) {
  const { path = [] } = await params;
  const route = `/${path.join("/")}`;
  if (
    route !== "/" &&
    route !== "/portfolio" &&
    route !== "/about" &&
    !/^\/(?:market\/)?0x[\da-f]{64}$/i.test(route)
  )
    notFound();

  return (
    <Suspense>
      <Terminal />
    </Suspense>
  );
}
