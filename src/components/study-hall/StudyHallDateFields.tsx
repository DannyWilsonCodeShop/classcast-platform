'use client';

import React from 'react';
import { formatLongDate, getTodayInSchoolTz, stepSchoolDay } from '@/lib/studyHallDates';

/** Reservation date: starts empty, teacher must choose. */
export function ReserveDateField({ value, onChange, id = 'studyhall-reserve-date' }: {
  value: string;
  onChange: (v: string) => void;
  id?: string;
}) {
  return (
    <div>
      <div className="flex items-center justify-between mb-1">
        <label htmlFor={id} className="block text-[11px] font-semibold text-gray-700">Date</label>
        {value && (
          <button type="button" onClick={() => onChange('')}
            className="text-[11px] font-semibold text-[#0065a3] underline px-1 py-0.5">
            Clear
          </button>
        )}
      </div>
      <input
        id={id}
        type="date"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        aria-describedby={`${id}-help`}
        className={`w-full max-w-full px-3 py-2.5 border rounded-xl text-sm focus:ring-2 focus:ring-[#0065a3] bg-white box-border ${value ? 'border-gray-200' : 'border-amber-400'}`}
      />
      <p id={`${id}-help`} className="text-[11px] text-gray-500 mt-1">
        {value ? 'Pick the day you want to pull students out.' : 'Choose a date. Pick the day you want to pull students out.'}
      </p>
    </div>
  );
}

/** Plain message shown next to the reserve button. */
export function ReservingForNote({ date }: { date: string }) {
  if (!date) {
    return <p className="text-xs font-semibold text-amber-700 text-center mb-2" role="status">Choose a date above before you reserve.</p>;
  }
  return (
    <p className="text-sm font-bold text-[#0065a3] text-center mb-2" role="status" style={{ fontFamily: 'var(--font-fredoka), Fredoka, sans-serif' }}>
      Reserving for {formatLongDate(date)}
    </p>
  );
}

/** Pick up tab date header: large label, optional different-day notice, date input. */
export function PickupDateHeader({ date, onChange, idPrefix = 'studyhall-pickup' }: {
  date: string;
  onChange: (v: string) => void;
  idPrefix?: string;
}) {
  const today = getTodayInSchoolTz();
  const isToday = date === today;
  const label = date ? `${isToday ? 'Today: ' : ''}${formatLongDate(date, true)}` : 'Choose a date';
  return (
    <div className="mb-4">
      <div className="flex items-center justify-center gap-2">
        <button type="button" aria-label="Previous school day" disabled={!date}
          onClick={() => onChange(stepSchoolDay(date || today, -1))}
          className="w-10 h-10 shrink-0 flex items-center justify-center rounded-full bg-gray-100 text-gray-700 active:bg-gray-200 text-lg">‹</button>
        <h2 className="flex-1 text-center text-xl sm:text-2xl font-bold text-[#0065a3] leading-tight"
          style={{ fontFamily: 'var(--font-fredoka), Fredoka, sans-serif' }} aria-live="polite">
          {label}
        </h2>
        <button type="button" aria-label="Next school day" disabled={!date}
          onClick={() => onChange(stepSchoolDay(date || today, 1))}
          className="w-10 h-10 shrink-0 flex items-center justify-center rounded-full bg-gray-100 text-gray-700 active:bg-gray-200 text-lg">›</button>
      </div>
      {!isToday && (
        <div role="alert" className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border-2 border-amber-400 bg-amber-50 px-3 py-2">
          <span className="text-sm font-bold text-amber-800">You are viewing a different day</span>
          <button type="button" onClick={() => onChange(today)}
            className="px-3 py-1.5 rounded-lg bg-amber-400 text-amber-950 text-sm font-bold active:scale-[0.98]">
            Back to today
          </button>
        </div>
      )}
      <div className="mt-3 flex items-center justify-center gap-2">
        <label htmlFor={`${idPrefix}-date`} className="text-[11px] font-semibold text-gray-600">Change date</label>
        <input id={`${idPrefix}-date`} type="date" value={date}
          onChange={(e) => onChange(e.target.value || today)}
          className="px-2.5 py-1.5 border border-gray-200 rounded-lg text-xs focus:ring-2 focus:ring-[#0065a3] bg-white" />
      </div>
    </div>
  );
}
