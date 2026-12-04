"use client";
import { useEffect, useRef, useState } from "react";

import { Button } from "@/components/ui/button";

/**
 * Área para o cliente assinar com o dedo (ou caneta/mouse) — confirmação
 * presencial da sessão. Devolve o PNG como data URL (ou null se vazio).
 * Eventos de ponteiro + `touch-action: none`: a página não rola enquanto se assina.
 */
export function AssinaturaNaTela({ aoMudar }: { aoMudar: (png: string | null) => void }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const desenhando = useRef(false);
  const [vazio, setVazio] = useState(true);

  // Resolução real = tamanho na tela × densidade de pixels (traço nítido no celular).
  useEffect(() => {
    const c = canvas.current;
    if (!c) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const { width, height } = c.getBoundingClientRect();
    c.width = Math.round(width * dpr);
    c.height = Math.round(height * dpr);
    const ctx = c.getContext("2d");
    if (!ctx) return;
    ctx.scale(dpr, dpr);
    ctx.lineWidth = 2.2;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.strokeStyle = "#111827";
  }, []);

  function ponto(e: React.PointerEvent<HTMLCanvasElement>) {
    const r = e.currentTarget.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }

  function inicio(e: React.PointerEvent<HTMLCanvasElement>) {
    const ctx = e.currentTarget.getContext("2d");
    if (!ctx) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    desenhando.current = true;
    const p = ponto(e);
    ctx.beginPath();
    ctx.moveTo(p.x, p.y);
  }

  function move(e: React.PointerEvent<HTMLCanvasElement>) {
    if (!desenhando.current) return;
    const ctx = e.currentTarget.getContext("2d");
    if (!ctx) return;
    const p = ponto(e);
    ctx.lineTo(p.x, p.y);
    ctx.stroke();
    if (vazio) setVazio(false);
  }

  function fim() {
    if (!desenhando.current) return;
    desenhando.current = false;
    if (!vazio && canvas.current) aoMudar(canvas.current.toDataURL("image/png"));
  }

  function limpar() {
    const c = canvas.current;
    const ctx = c?.getContext("2d");
    if (!c || !ctx) return;
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, c.width, c.height);
    ctx.restore();
    setVazio(true);
    aoMudar(null);
  }

  return (
    <div className="space-y-2">
      <canvas
        ref={canvas}
        aria-label="Área para o cliente assinar com o dedo"
        className="h-40 w-full touch-none rounded-md border border-border-strong bg-white"
        onPointerDown={inicio}
        onPointerMove={move}
        onPointerUp={fim}
        onPointerLeave={fim}
        onPointerCancel={fim}
      />
      <div className="flex items-center justify-between text-xs text-muted-foreground">
        <span>{vazio ? "O cliente assina aqui com o dedo." : "Assinatura registrada."}</span>
        <Button type="button" variant="ghost" size="sm" onClick={limpar} disabled={vazio}>
          Limpar
        </Button>
      </div>
    </div>
  );
}
