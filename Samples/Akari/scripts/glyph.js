// Pickup icons, drawn as white outlines centred on (x, y). `s` scales them (1 = in-world size).

export function drawGlyph(ctx, type, x, y, s = 1) {
    ctx.save();
    ctx.translate(x, y);
    ctx.scale(s, s);
    ctx.strokeStyle = '#fff';
    ctx.lineWidth = 2 / s;
    ctx.beginPath();
    switch (type) {
        case 'shield':
            ctx.arc(0, 0, 5, 0, Math.PI * 2);
            break;
        case 'pulse':
            for (let i = 0; i < 4; i++) {
                const a = (i * Math.PI) / 2 + Math.PI / 4;
                ctx.moveTo(Math.cos(a) * 3, Math.sin(a) * 3);
                ctx.lineTo(Math.cos(a) * 8, Math.sin(a) * 8);
            }
            break;
        case 'slow':   // hourglass
            ctx.moveTo(-4.5, -6); ctx.lineTo(4.5, -6); ctx.lineTo(-4.5, 6); ctx.lineTo(4.5, 6); ctx.closePath();
            break;
        case 'phase':  // dashed ring
            ctx.setLineDash([3, 3]);
            ctx.arc(0, 0, 5, 0, Math.PI * 2);
            break;
        case 'lure':   // a thing and its echo
            ctx.arc(-3.5, 0, 3.5, 0, Math.PI * 2);
            ctx.moveTo(7, 0);
            ctx.arc(3.5, 0, 3.5, 0, Math.PI * 2);
            break;
        case 'magnet': // horseshoe
            ctx.moveTo(-5, -6); ctx.lineTo(-5, 0); ctx.arc(0, 0, 5, Math.PI, 0, true); ctx.lineTo(5, -6);
            break;
    }
    ctx.stroke();
    ctx.restore();
}
