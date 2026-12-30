"use client";
import { useUser } from "@/hooks/auth/AuthProvider";

import { AlertsBell } from "./AlertsBell";
import { TenantSwitcher } from "./TenantSwitcher";
import { UserMenu } from "./UserMenu";
import { SearchTrigger } from "./SearchTrigger";

export function TopBar() {
  // O perfil Financeiro (0282) não acompanha a central de avisos do
  // atendimento (e a API dela é fechada para ele).
  const perfilFinanceiro = useUser().perfil_financeiro === true;
  return (
    <header className="sticky top-0 z-20 flex h-14 items-center justify-between gap-4 border-b bg-background/95 px-6 backdrop-blur">
      <div className="flex items-center gap-2">
        <TenantSwitcher />
      </div>
      <div className="flex flex-1 justify-center md:max-w-md">
        <SearchTrigger />
      </div>
      <div className="flex items-center gap-2">
        {perfilFinanceiro ? null : <AlertsBell />}
        <UserMenu />
      </div>
    </header>
  );
}
