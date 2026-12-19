import { round2 } from '../../common/dates.js';

function round4(n) {
  return Math.round((Number(n) + Number.EPSILON) * 10000) / 10000;
}

export const KPI_DEFINITIONS = {
  rooms_available: 'rooms_total - rooms_out_of_order',
  occupancy_pct: '(rooms_sold / rooms_available) * 100',
  adr: 'room_revenue / rooms_sold',
  revpar: 'room_revenue / rooms_available',
  trevpar: 'total_revenue / rooms_available',
};

export function computeKpis({
  rooms_total = 0,
  rooms_out_of_order = 0,
  rooms_sold = 0,
  room_revenue = 0,
  fnb_revenue = 0,
  other_revenue = 0,
}) {
  const totalRooms = Number(rooms_total);
  const ooo = Number(rooms_out_of_order);
  const sold = Number(rooms_sold);
  const roomRev = round2(Number(room_revenue));
  const fnbRev = round2(Number(fnb_revenue));
  const otherRev = round2(Number(other_revenue));
  const totalRev = round2(roomRev + fnbRev + otherRev);

  const available = Math.max(0, totalRooms - ooo);
  const occupancy_pct = available > 0 ? round4((sold / available) * 100) : 0;
  const adr = sold > 0 ? round2(roomRev / sold) : 0;
  const revpar = available > 0 ? round2(roomRev / available) : 0;
  const trevpar = available > 0 ? round2(totalRev / available) : 0;

  return {
    rooms_available: available,
    rooms_sold: sold,
    room_revenue: roomRev,
    fnb_revenue: fnbRev,
    other_revenue: otherRev,
    total_revenue: totalRev,
    occupancy_pct,
    adr,
    revpar,
    trevpar,
  };
}
