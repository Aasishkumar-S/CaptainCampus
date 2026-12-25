import { Bar, BarChart, CartesianGrid, Legend, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import type { OperationalReport } from '@captain-campus/shared_types';

export function TripVolumeChart({ days }: { days: OperationalReport['byDate'] }) {
  if (!days.some((row) => row.total > 0)) {
    return <p className="py-8 text-center text-sm text-slate-500">No trips were scheduled in this period.</p>;
  }
  return <div className="h-64 min-w-0 w-full" aria-label="Trip counts by scheduled date">
    <ResponsiveContainer width="100%" height="100%">
      <BarChart data={days} margin={{ left: -16, right: 12, top: 12 }}>
        <CartesianGrid vertical={false} strokeDasharray="3 3" stroke="#94a3b855" />
        <XAxis dataKey="date" tickFormatter={(date: string) => date.slice(5)} minTickGap={12} tick={{ fontSize: 12 }} />
        <YAxis allowDecimals={false} />
        <Tooltip contentStyle={{ color: '#0f172a' }} />
        <Legend />
        <Bar dataKey="total" name="All trip records" fill="#4f46e5" isAnimationActive={false} />
        <Bar dataKey="completed" name="Completed" fill="#047857" isAnimationActive={false} />
      </BarChart>
    </ResponsiveContainer>
  </div>;
}
