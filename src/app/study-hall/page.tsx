'use client';

import React, { useState, useEffect, useCallback } from 'react';
import { useTransitionRouter as useRouter } from '@/hooks/useTransitionRouter';
import { TestTrackerCalendar } from '@/components/study-hall/TestTrackerCalendar';
import { ReserveDateField, ReservingForNote, PickupDateHeader } from '@/components/study-hall/StudyHallDateFields';
import { getTodayInSchoolTz, readSessionReserveDate, writeSessionReserveDate, formatShortDate, formatLongDate } from '@/lib/studyHallDates';
import { GRADES, gradeLabel, DEFAULT_GRADE, teachersForGrade, isValidTeacherForGrade } from '@/lib/studyHallTeachers';

interface StudentResult {
  name: string;
  homeroom?: string;
  studyHallTeacher?: string;
}

interface PulloutEntry {
  pulloutId: string;
  studentName: string;
  pulloutDate: string;
  requestedByName: string;
  reason?: string;
  homeroom?: string;
  studyHallTeacher?: string;
  status: string;
}

export default function PublicStudyHallPage() {
  const router = useRouter();
  const [activeTab, setActiveTab] = useState<'request' | 'today' | 'tests'>('request');
  const [searchQuery, setSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState<StudentResult[]>([]);
  const [searching, setSearching] = useState(false);
  const [selectedStudent, setSelectedStudent] = useState<StudentResult | null>(null);
  const [customStudentName, setCustomStudentName] = useState('');
  // Reservation date starts empty. Remembered for this browser session only (sessionStorage).
  const [pulloutDate, setPulloutDateState] = useState('');
  const setPulloutDate = (v: string) => { setPulloutDateState(v); writeSessionReserveDate(v); };
  const [grade, setGrade] = useState<string>(DEFAULT_GRADE);
  const [teacherName, setTeacherName] = useState('');
  const [customTeacher, setCustomTeacher] = useState('');
  const [reason, setReason] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [success, setSuccess] = useState(false);
  const [bulkAdding, setBulkAdding] = useState(false);
  const [bulkCount, setBulkCount] = useState(0);
  // Multi-select "chips": students queued to be added together (like an email To: field)
  const [selectedStudents, setSelectedStudents] = useState<StudentResult[]>([]);
  const [lastReservedDate, setLastReservedDate] = useState('');
  // Per-student outcome of the last request/batch. Conflicts are never moved: the teacher picks the suggested day.
  type BookingResult = { name: string; ok: boolean; message?: string; nextAvailableDate?: string };
  const [results, setResults] = useState<BookingResult[]>([]);
  const [myRequests, setMyRequests] = useState<Array<{ studentName: string; pulloutDate: string }>>([]);

  // Today's list state
  const [todayList, setTodayList] = useState<PulloutEntry[]>([]);
  const [loadingToday, setLoadingToday] = useState(false);
  const [viewDate, setViewDate] = useState(getTodayInSchoolTz());

  // Restore the reservation date picked earlier in this session (if any)
  useEffect(() => { setPulloutDateState(readSessionReserveDate()); }, []);
  // Load last selected grade + teacher from localStorage (per device)
  useEffect(() => {
    const savedGrade = localStorage.getItem('classcast_studyhall_grade');
    const effectiveGrade = savedGrade && GRADES.includes(savedGrade) ? savedGrade : DEFAULT_GRADE;
    setGrade(effectiveGrade);

    const saved = localStorage.getItem('classcast_studyhall_teacher');
    // Only restore the saved teacher if it's valid for the restored grade.
    if (saved && isValidTeacherForGrade(saved, effectiveGrade)) setTeacherName(saved);

    const savedReason = localStorage.getItem('classcast_studyhall_reason');
    if (savedReason) setReason(savedReason);
  }, []);

  // Save grade selection to localStorage
  useEffect(() => {
    if (grade) localStorage.setItem('classcast_studyhall_grade', grade);
  }, [grade]);

  // Save teacher selection to localStorage
  useEffect(() => {
    if (teacherName && teacherName !== 'Other') {
      localStorage.setItem('classcast_studyhall_teacher', teacherName);
    }
  }, [teacherName]);

  // When the grade changes, clear a teacher that isn't valid for the new grade.
  // (Shared destinations like Cafeteria/Other stay valid for every grade.)
  const handleGradeChange = (newGrade: string) => {
    setGrade(newGrade);
    if (teacherName && !isValidTeacherForGrade(teacherName, newGrade)) {
      setTeacherName('');
    }
  };

  // Save reason to localStorage
  useEffect(() => {
    if (reason) {
      localStorage.setItem('classcast_studyhall_reason', reason);
    }
  }, [reason]);

  // Fetch pickup list when tab is active, date changes, or after adding
  const [todayRefreshKey, setTodayRefreshKey] = useState(0);
  useEffect(() => {
    if (activeTab !== 'today') return;
    const fetchList = async () => {
      setLoadingToday(true);
      try {
        const res = await fetch(`/api/study-hall?date=${viewDate}`);
        const data = await res.json();
        if (data.success) setTodayList(data.pullouts || []);
      } catch {} finally { setLoadingToday(false); }
    };
    fetchList();
  }, [activeTab, todayRefreshKey, viewDate]); // re-fetch after a successful add

  // Search students
  useEffect(() => {
    if (searchQuery.includes(',')) return;
    if (searchQuery.length < 2) { setSearchResults([]); return; }
    const timer = setTimeout(async () => {
      setSearching(true);
      try {
        const res = await fetch(`/api/study-hall/search?q=${encodeURIComponent(searchQuery)}`);
        const data = await res.json();
        if (data.success) setSearchResults(data.students || []);
      } catch {} finally { setSearching(false); }
    }, 300);
    return () => clearTimeout(timer);
  }, [searchQuery]);

  const getEffectiveTeacher = () => teacherName === 'Other' ? customTeacher.trim() : teacherName;
  const getEffectiveStudent = () => selectedStudent?.name || customStudentName.trim();

  // Add a student to the chip list (dedupe by name), then clear the search box
  const addStudentChip = (student: StudentResult) => {
    setSelectedStudents(prev => {
      if (prev.some(s => s.name.toLowerCase() === student.name.toLowerCase())) return prev;
      return [...prev, student];
    });
    setSearchQuery('');
    setSearchResults([]);
    setSelectedStudent(null);
    setCustomStudentName('');
  };

  const removeStudentChip = (name: string) => {
    setSelectedStudents(prev => prev.filter(s => s.name !== name));
  };

  const submitSingleStudent = useCallback(async (studentName: string, dateOverride?: string): Promise<{ success: boolean; error?: string; effectiveDate?: string; nextAvailableDate?: string }> => {
    const teacher = getEffectiveTeacher();
    const date = dateOverride || pulloutDate;
    if (!studentName || !date || !teacher) return { success: false };
    try {
      const res = await fetch('/api/study-hall', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          studentName,
          pulloutDate: date,
          requestedBy: 'public_' + teacher.toLowerCase().replace(/\s+/g, '_'),
          requestedByName: teacher,
          reason,
          teamId: '',
        }),
      });
      const data = await res.json();
      return {
        success: data.success,
        error: data.error,
        effectiveDate: data.pullout?.pulloutDate,
        nextAvailableDate: data.nextAvailableDate,
      };
    } catch { return { success: false }; }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pulloutDate, teacherName, customTeacher, reason]);

  // Teacher clicked a suggested day: submit that one student for exactly that date.
  const requestInstead = async (name: string, date: string) => {
    const result = await submitSingleStudent(name, date);
    if (result.success) {
      setLastReservedDate(date);
      setMyRequests(prev => [...prev, { studentName: name, pulloutDate: date }]);
      setResults(prev => prev.map(r => r.name === name ? { name, ok: true } : r));
      setTodayRefreshKey(k => k + 1);
    } else {
      setResults(prev => prev.map(r => r.name === name ? { name, ok: false, message: result.error || 'Could not add this student.', nextAvailableDate: result.nextAvailableDate } : r));
    }
  };
  const handleBulkPaste = useCallback(async (text: string) => {
    const names = text.split(',').map(n => n.trim()).filter(n => n.length >= 2);
    if (names.length < 2) return false;

    const teacher = getEffectiveTeacher();
    if (!teacher) return false;

    setBulkAdding(true);
    setBulkCount(0);
    setResults([]);
    let added = 0;
    const batch: BookingResult[] = [];
    for (const name of names) {
      const result = await submitSingleStudent(name);
      if (result.success) {
        added++;
        setBulkCount(added);
        setLastReservedDate(result.effectiveDate || pulloutDate);
        setMyRequests(prev => [...prev, { studentName: name, pulloutDate: result.effectiveDate || pulloutDate }]);
        batch.push({ name, ok: true });
      } else {
        batch.push({ name, ok: false, message: result.error || 'Could not add this student.', nextAvailableDate: result.nextAvailableDate });
      }
    }
    setBulkAdding(false);
    setSearchQuery('');
    setCustomStudentName('');
    setSuccess(true);
    setResults(batch);
    setTimeout(() => setSuccess(false), 3000);
    setTodayRefreshKey(k => k + 1);
    return true;
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pulloutDate, teacherName, customTeacher, reason, submitSingleStudent]);

  const handleSubmit = async () => {
    // Comma-paste fallback still supported
    if (searchQuery.includes(',')) {
      await handleBulkPaste(searchQuery);
      return;
    }

    const teacher = getEffectiveTeacher();
    if (!teacher || !pulloutDate) return;

    // Build the list of names to add: all chips, plus a typed name still in the box.
    const names: string[] = selectedStudents.map(s => s.name);
    const typed = getEffectiveStudent();
    if (typed && !names.some(n => n.toLowerCase() === typed.toLowerCase())) {
      names.push(typed);
    }
    if (names.length === 0) return;

    // Single name → keep the simple path
    if (names.length === 1) {
      setSubmitting(true);
      setResults([]);
      try {
        const result = await submitSingleStudent(names[0]);
        if (result.success) {
          setLastReservedDate(result.effectiveDate || pulloutDate);
          setMyRequests(prev => [...prev, { studentName: names[0], pulloutDate: result.effectiveDate || pulloutDate }]);
          setSelectedStudent(null);
          setSelectedStudents([]);
          setSearchQuery('');
          setCustomStudentName('');
          setSuccess(true);
          setTimeout(() => setSuccess(false), 2000);
          setTodayRefreshKey(k => k + 1);
        } else if (result.error) {
          // Persistent banner (not a toast) naming the teacher and date; refresh the list to show the truth.
          setResults([{ name: names[0], ok: false, message: result.error, nextAvailableDate: result.nextAvailableDate }]);
          setTodayRefreshKey(k => k + 1);
        }
      } finally { setSubmitting(false); }
      return;
    }

    // Multiple chips → add them all
    setBulkAdding(true);
    setBulkCount(0);
    setResults([]);
    let added = 0;
    const batch: BookingResult[] = [];
    for (const name of names) {
      const result = await submitSingleStudent(name);
      if (result.success) {
        added++;
        setBulkCount(added);
        setLastReservedDate(result.effectiveDate || pulloutDate);
        setMyRequests(prev => [...prev, { studentName: name, pulloutDate: result.effectiveDate || pulloutDate }]);
        batch.push({ name, ok: true });
      } else {
        batch.push({ name, ok: false, message: result.error || 'Could not add this student.', nextAvailableDate: result.nextAvailableDate });
      }
    }
    setBulkAdding(false);
    setSelectedStudents([]);
    setSelectedStudent(null);
    setSearchQuery('');
    setCustomStudentName('');
    setSuccess(true);
    setResults(batch);
    setTimeout(() => setSuccess(false), 3000);
    setTodayRefreshKey(k => k + 1);
  };

  const handleInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const val = e.target.value;
    setSearchQuery(val);
    setSelectedStudent(null);
    setCustomStudentName(val);
  };

  // Group today's list by Study Hall (studyHallTeacher field)
  const groupedByStudyHall = todayList.reduce((acc, entry) => {
    const sh = entry.studyHallTeacher || entry.homeroom || 'Unassigned';
    if (!acc[sh]) acc[sh] = [];
    acc[sh].push(entry);
    return acc;
  }, {} as Record<string, PulloutEntry[]>);

  const sortedStudyHalls = Object.keys(groupedByStudyHall).sort((a, b) => {
    if (a === 'Unassigned') return 1;
    if (b === 'Unassigned') return -1;
    return a.localeCompare(b);
  });

  const handleDeletePullout = async (pulloutId: string) => {
    try {
      const res = await fetch(`/api/study-hall?pulloutId=${pulloutId}`, { method: 'DELETE' });
      const data = await res.json();
      if (data.success) {
        setTodayList(prev => prev.filter(p => p.pulloutId !== pulloutId));
        setMyRequests(prev => prev.filter((_, i) => i !== prev.findIndex(r => (r as any).pulloutId === pulloutId)));
      }
    } catch {}
  };

  return (
    <div className="h-[100dvh] bg-[#f4f7fb] flex flex-col">
      <style jsx global>{`
        .scroll-area::-webkit-scrollbar { display: none; }
        .scroll-area { -ms-overflow-style: none; scrollbar-width: none; }
        .safe-top { padding-top: env(safe-area-inset-top, 0px); }
        .safe-bottom { padding-bottom: env(safe-area-inset-bottom, 0px); }
      `}</style>

      {/* eslint-disable-next-line @next/next/no-page-custom-font */}
      <link href="https://fonts.googleapis.com/css2?family=Grand+Hotel&display=swap" rel="stylesheet" />

      {/* Header */}
      <div className="bg-[#e9eff5] text-[#0065a3] px-4 py-3 flex items-center justify-between safe-top shrink-0 border-b border-[#d8e2ec]">
        <button onClick={() => router.push('/about')} className="flex items-center gap-2">
          <img src="/MyClassCast36.png" alt="" className="w-4 h-4 object-contain" />
          <span style={{ fontFamily: "'Grand Hotel', cursive" }} className="text-xl text-[#0065a3]">ClassCast</span>
        </button>
        <img src="/CristoReyLogo.png" alt="Cristo Rey" className="h-8 object-contain" />
      </div>

      {/* Tab bar */}
      <div className="flex border-b border-[#d8e2ec] shrink-0 bg-[#e9eff5]">
        <button
          onClick={() => setActiveTab('request')}
          className={`flex-1 py-3 text-xs font-bold text-center transition-colors ${activeTab === 'request' ? 'text-[#0065a3] border-b-2 border-[#0065a3]' : 'text-gray-400'}`}
        >
          Request Pullout
        </button>
        <button
          onClick={() => { setViewDate(getTodayInSchoolTz()); setActiveTab('today'); setTodayRefreshKey(k => k + 1); }}
          className={`flex-1 py-3 text-xs font-bold text-center transition-colors relative ${activeTab === 'today' ? 'text-[#0065a3] border-b-2 border-[#0065a3]' : 'text-gray-400'}`}
        >
          Today&apos;s List{todayList.length > 0 && <span className="ml-1 bg-[#0065a3] text-white text-[9px] px-1.5 py-0.5 rounded-full">{todayList.length}</span>}
        </button>
        <button
          onClick={() => setActiveTab('tests')}
          className={`flex-1 py-3 text-xs font-bold text-center transition-colors ${activeTab === 'tests' ? 'text-[#0065a3] border-b-2 border-[#0065a3]' : 'text-gray-400'}`}
        >
          Test Tracker
        </button>
      </div>

      {/* Scrollable content area */}
      <div className="flex-1 overflow-y-auto scroll-area safe-bottom">
        {activeTab === 'request' ? (
          /* ===== REQUEST TAB ===== */
          <div className="max-w-md mx-auto px-4 py-5">
            <div className="text-center mb-5">
              <h1 className="text-lg font-bold text-stone-900" style={{ fontFamily: 'var(--font-fredoka), Fredoka, sans-serif' }}>Study Hall Pullout</h1>
              <p className="text-[11px] text-stone-500 mt-0.5">Add students to the pullout list</p>
            </div>

            {success && (
              <div className="mb-4 p-3 bg-green-50 border border-green-200 rounded-xl text-xs text-green-700 text-center font-medium animate-pulse">
                {bulkCount > 1 ? `✓ ${bulkCount} students added` : '✓ Student added to pullout list'}{lastReservedDate ? ` for ${formatLongDate(lastReservedDate)}` : ''}
              </div>
            )}

            {results.length > 0 && (
              <div role="alert" className="mb-4 p-3 bg-amber-50 border border-amber-300 rounded-xl text-sm text-amber-900">
                <ul className="space-y-2">
                  {results.map(r => (
                    <li key={r.name} className="text-center font-semibold">
                      {r.ok ? `✓ ${r.name}: booked` : `⚠ ${r.message}`}
                      {!r.ok && r.nextAvailableDate && (
                        <div className="mt-1">
                          <span className="text-xs font-normal">Next available: {formatLongDate(r.nextAvailableDate)}. </span>
                          <button type="button" onClick={() => requestInstead(r.name, r.nextAvailableDate!)} className="px-3 py-1 bg-amber-600 text-white rounded-lg text-xs font-semibold hover:bg-amber-700">
                            Request {formatLongDate(r.nextAvailableDate)} instead
                          </button>
                        </div>
                      )}
                    </li>
                  ))}
                </ul>
                <div className="text-center mt-2">
                  <button type="button" onClick={() => setResults([])} className="underline text-xs font-medium">Dismiss</button>
                </div>
              </div>
            )}
            {bulkAdding && (
              <div className="mb-4 p-3 bg-blue-50 border border-blue-200 rounded-xl text-xs text-blue-700 text-center font-medium">
                Adding students... ({bulkCount} added so far)
              </div>
            )}

            <div className="bg-white rounded-2xl p-4 mb-4 border border-stone-200/60 shadow-sm overflow-hidden">
              {/* Grade dropdown — scopes the teacher list below */}
              <div className="mb-3">
                <label className="block text-[10px] font-medium text-gray-600 mb-1">Grade</label>
                <select
                  value={grade}
                  onChange={(e) => handleGradeChange(e.target.value)}
                  className="w-full px-3 py-3 border border-gray-200 rounded-xl text-sm bg-white focus:ring-2 focus:ring-[#0065a3] focus:border-[#0065a3] appearance-none"
                  style={{ backgroundImage: `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='12' viewBox='0 0 24 24' fill='none' stroke='%23666' stroke-width='2'%3E%3Cpolyline points='6 9 12 15 18 9'%3E%3C/polyline%3E%3C/svg%3E")`, backgroundRepeat: 'no-repeat', backgroundPosition: 'right 12px center' }}
                >
                  {GRADES.map(g => (
                    <option key={g} value={g}>{gradeLabel(g)}</option>
                  ))}
                </select>
              </div>

              {/* Teacher dropdown — scoped to the selected grade (+ shared destinations) */}
              <div className="mb-3">
                <label className="block text-[10px] font-medium text-gray-600 mb-1">Your Name</label>
                <select
                  value={teacherName}
                  onChange={(e) => setTeacherName(e.target.value)}
                  className="w-full px-3 py-3 border border-gray-200 rounded-xl text-sm bg-white focus:ring-2 focus:ring-[#0065a3] focus:border-[#0065a3] appearance-none"
                  style={{ backgroundImage: `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='12' viewBox='0 0 24 24' fill='none' stroke='%23666' stroke-width='2'%3E%3Cpolyline points='6 9 12 15 18 9'%3E%3C/polyline%3E%3C/svg%3E")`, backgroundRepeat: 'no-repeat', backgroundPosition: 'right 12px center' }}
                >
                  <option value="">Select your name...</option>
                  {teachersForGrade(grade).map(t => (
                    <option key={t} value={t}>{t}</option>
                  ))}
                </select>
                {teacherName === 'Other' && (
                  <input
                    type="text"
                    value={customTeacher}
                    onChange={(e) => setCustomTeacher(e.target.value)}
                    placeholder="Enter your name..."
                    className="w-full mt-2 px-3 py-3 border border-gray-200 rounded-xl text-sm focus:ring-2 focus:ring-[#0065a3] focus:border-[#0065a3]"
                  />
                )}
              </div>

              {/* Student Search */}
              <div className="relative mb-3">
                <label className="block text-[10px] font-medium text-gray-600 mb-1">Student Name(s)</label>
                {/* Selected students as removable chips (add several before submitting) */}
                {selectedStudents.length > 0 && (
                  <div className="flex flex-wrap gap-1.5 mb-2">
                    {selectedStudents.map((s) => (
                      <span key={s.name} className="inline-flex items-center gap-1 bg-[#0065a3]/10 text-[#0065a3] rounded-full pl-2.5 pr-1.5 py-1 text-xs font-medium">
                        {s.name}
                        <button
                          type="button"
                          onClick={() => removeStudentChip(s.name)}
                          className="w-4 h-4 flex items-center justify-center rounded-full hover:bg-[#0065a3]/20 text-[#0065a3]"
                          aria-label={`Remove ${s.name}`}
                        >✕</button>
                      </span>
                    ))}
                  </div>
                )}
                <input
                  type="text"
                  value={searchQuery}
                  onChange={handleInputChange}
                  placeholder={selectedStudents.length > 0 ? 'Add another student…' : 'Search a student by name…'}
                  className="w-full px-3 py-3 border border-gray-200 rounded-xl text-sm focus:ring-2 focus:ring-[#0065a3] focus:border-[#0065a3]"
                />
                {searching && (
                  <div className="absolute right-3 top-9">
                    <div className="w-4 h-4 border-2 border-[#0065a3] border-t-transparent rounded-full animate-spin" />
                  </div>
                )}
                {searchResults.length > 0 && (
                  <div className="absolute z-10 left-0 right-0 top-full mt-1 bg-white border border-gray-200 rounded-xl shadow-lg max-h-48 overflow-y-auto">
                    {searchResults
                      .filter(s => !selectedStudents.some(sel => sel.name.toLowerCase() === s.name.toLowerCase()))
                      .map((student, i) => (
                      <button
                        key={i}
                        onClick={() => addStudentChip(student)}
                        className="w-full text-left px-3 py-3 hover:bg-gray-50 border-b border-gray-100 last:border-b-0 active:bg-gray-100"
                      >
                        <p className="text-sm font-medium text-gray-800">{student.name}</p>
                        {student.homeroom && <p className="text-[10px] text-gray-500">Study Hall: {student.homeroom}</p>}
                      </button>
                    ))}
                  </div>
                )}
                {searchQuery.length >= 2 && !searchQuery.includes(',') && searchResults.length === 0 && !searching && (
                  <p className="text-[9px] text-gray-400 mt-1">Not found? Type the full name — it&apos;ll be added when you submit.</p>
                )}
                {selectedStudents.length === 0 && searchQuery.length < 2 && (
                  <p className="text-[9px] text-gray-400 mt-1">Search and tap a name to add it. Add as many as you need, then submit them all at once.</p>
                )}
                {searchQuery.includes(',') && (
                  <p className="text-[9px] text-[#0065a3] mt-1 font-medium">
                    Bulk paste: {searchQuery.split(',').map(n => n.trim()).filter(n => n.length >= 2).length} names detected
                  </p>
                )}
              </div>

              <div className="space-y-3 mb-3">
                <div>
                  <ReserveDateField value={pulloutDate} onChange={setPulloutDate} />
                </div>
                <div>
                  <label className="block text-[10px] font-medium text-gray-600 mb-1">Reason (optional)</label>
                  <input type="text" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g., Tutoring"
                    className="w-full px-3 py-2.5 border border-gray-200 rounded-xl text-sm focus:ring-1 focus:ring-[#0065a3]" />
                </div>
              </div>

              {(() => {
                const chipCount = selectedStudents.length;
                const typed = getEffectiveStudent();
                const typedCounts = typed && !selectedStudents.some(s => s.name.toLowerCase() === typed.toLowerCase()) ? 1 : 0;
                const commaCount = searchQuery.includes(',') ? searchQuery.split(',').map(n => n.trim()).filter(n => n.length >= 2).length : 0;
                const total = commaCount || (chipCount + typedCounts);
                const hasTeacher = !!getEffectiveTeacher();
                return (
                  <>
                  <ReservingForNote date={pulloutDate} />
                  <button onClick={handleSubmit} disabled={total === 0 || !hasTeacher || !pulloutDate || submitting || bulkAdding}
                    className="w-full py-3 bg-[#0065a3] text-white rounded-xl text-sm font-bold disabled:opacity-50 active:scale-[0.98] transition-transform">
                    {bulkAdding ? `Adding... (${bulkCount})` : submitting ? 'Adding...' : total > 1 ? `Add ${total} Students to Pullout List` : 'Add to Pullout List'}
                  </button>
                  </>
                );
              })()}
            </div>

            {/* Session list */}
            {myRequests.length > 0 && (
              <div className="mb-4">
                <div className="flex items-center justify-between mb-2">
                  <h2 className="text-sm font-bold text-[#0065a3]">Added This Session</h2>
                  <span className="text-[10px] text-gray-400 bg-gray-100 px-2 py-0.5 rounded-full">{myRequests.length}</span>
                </div>
                <div className="space-y-1.5 max-h-40 overflow-y-auto scroll-area">
                  {myRequests.map((req, i) => (
                    <div key={i} className="flex items-center gap-2 p-2.5 bg-gray-50 rounded-xl">
                      <div className="w-6 h-6 bg-[#0065a3]/10 rounded-full flex items-center justify-center shrink-0">
                        <span className="text-[9px] text-[#0065a3] font-bold">{req.studentName.charAt(0)}</span>
                      </div>
                      <span className="text-xs text-gray-700 flex-1 truncate">{req.studentName}</span>
                      <span className="text-[10px] text-gray-400">{formatShortDate(req.pulloutDate)}</span>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Join CTA removed */}
          </div>
        ) : activeTab === 'today' ? (
          /* ===== TODAY'S LIST TAB ===== */
          <div className="max-w-md mx-auto px-4 py-5">
            <div className="text-center mb-4">
              <h1 className="text-lg font-bold text-stone-900" style={{ fontFamily: 'var(--font-fredoka), Fredoka, sans-serif' }}>Today&apos;s List</h1>
            </div>
            <PickupDateHeader date={viewDate} onChange={setViewDate} idPrefix="studyhall-public-pickup" />
            {loadingToday ? (
              <div className="flex justify-center py-10">
                <div className="w-6 h-6 border-2 border-[#0065a3] border-t-transparent rounded-full animate-spin" />
              </div>
            ) : todayList.length === 0 ? (
              <div className="text-center py-10">
                <div className="w-12 h-12 bg-gray-100 rounded-full flex items-center justify-center mx-auto mb-3">
                  <span className="text-xl">📋</span>
                </div>
                <p className="text-sm text-gray-500">No students on the pullout list for {viewDate === getTodayInSchoolTz() ? 'today' : formatLongDate(viewDate)}</p>
                <button onClick={() => setActiveTab('request')} className="mt-3 text-xs text-[#0065a3] font-medium">
                  + Add a student
                </button>
              </div>
            ) : (
              <>
                {/* Summary */}
                <div className="flex items-center justify-between mb-4 p-3 bg-[#0065a3]/5 rounded-xl">
                  <span className="text-xs font-medium text-[#0065a3]">Total Students</span>
                  <span className="text-sm font-bold text-[#0065a3]">{todayList.length}</span>
                </div>

                {/* Grouped by Study Hall */}
                <div className="space-y-4">
                  {sortedStudyHalls.map(studyHall => (
                    <div key={studyHall}>
                      <div className="flex items-center gap-2 mb-2">
                        <div className="w-5 h-5 bg-[#0065a3] rounded-full flex items-center justify-center shrink-0">
                          <span className="text-[8px] text-white font-bold">{groupedByStudyHall[studyHall].length}</span>
                        </div>
                        <h3 className="text-xs font-bold text-gray-700">{studyHall} Study Hall</h3>
                      </div>
                      <div className="space-y-1.5 ml-7">
                        {groupedByStudyHall[studyHall].map((entry) => (
                          <div key={entry.pulloutId} className="flex items-center gap-2 p-2.5 bg-gray-50 rounded-xl">
                            <div className="flex-1 min-w-0">
                              <p className="text-xs font-medium text-gray-800 truncate">{entry.studentName}</p>
                              <p className="text-[10px] text-gray-400">
                                {entry.requestedByName}{entry.reason ? ` · ${entry.reason}` : ''}
                              </p>
                            </div>
                            <button
                              onClick={() => handleDeletePullout(entry.pulloutId)}
                              className="shrink-0 w-6 h-6 flex items-center justify-center rounded-full hover:bg-red-50 text-gray-300 hover:text-red-500 transition-colors"
                              title="Remove student"
                            >
                              <span className="text-sm">✕</span>
                            </button>
                          </div>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              </>
            )}
          </div>
        ) : activeTab === 'tests' ? (
          /* ===== TEST TRACKER TAB ===== */
          <TestTrackerCalendar />
        ) : null}
      </div>
    </div>
  );
}
