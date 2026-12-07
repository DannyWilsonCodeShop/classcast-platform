'use client';

import React, { useState, useEffect } from 'react';
import { GRADES, gradeLabel, DEFAULT_GRADE, teachersForGrade, isValidTeacherForGrade, GRADE_TEACHERS } from '@/lib/studyHallTeachers';
import { getTodayInSchoolTz } from '@/lib/studyHallDates';

interface TestEntry {
  entryId: string;
  teacherName: string;
  subject: string;
  testType: 'summative' | 'formative';
  testDate: string;
}

export function TestTrackerCalendar() {
  const [currentMonth, setCurrentMonth] = useState(() => {
    const now = new Date();
    return { year: now.getFullYear(), month: now.getMonth() };
  });
  const [tests, setTests] = useState<TestEntry[]>([]);
  const [loading, setLoading] = useState(false);
  const [showAddModal, setShowAddModal] = useState(false);
  const [selectedDate, setSelectedDate] = useState<string | null>(null);
  const [selectedDayTests, setSelectedDayTests] = useState<TestEntry[]>([]);

  // Add form state
  const [grade, setGrade] = useState<string>(() => {
    if (typeof window !== 'undefined') {
      const g = localStorage.getItem('classcast_studyhall_grade');
      if (g && GRADES.includes(g)) return g;
    }
    return DEFAULT_GRADE;
  });
  const [teacherName, setTeacherName] = useState(() => {
    if (typeof window !== 'undefined') {
      const g = localStorage.getItem('classcast_studyhall_grade') || DEFAULT_GRADE;
      const t = localStorage.getItem('classcast_studyhall_teacher') || '';
      // Only restore the saved teacher if it's valid for the saved grade.
      if (t && isValidTeacherForGrade(t, g)) return t;
    }
    return '';
  });

  const handleGradeChange = (newGrade: string) => {
    setGrade(newGrade);
    if (typeof window !== 'undefined') localStorage.setItem('classcast_studyhall_grade', newGrade);
    if (teacherName && !isValidTeacherForGrade(teacherName, newGrade)) setTeacherName('');
  };
  const [subject, setSubject] = useState('');
  const [testType, setTestType] = useState<'summative' | 'formative'>('summative');
  const [submitting, setSubmitting] = useState(false);
  const [addError, setAddError] = useState('');
  const [addWarning, setAddWarning] = useState('');
  const [suggestedDate, setSuggestedDate] = useState('');

  // --- Hidden random name selector (revealed by the "More" button at the bottom) ---
  const [showMore, setShowMore] = useState(false);
  const [rosterStudents, setRosterStudents] = useState<Array<{ name: string; grade: string }>>([]);
  const [pickMode, setPickMode] = useState<'student' | 'teacher'>('student');
  const [pickedName, setPickedName] = useState<string>('');
  const [picking, setPicking] = useState(false);

  // Lazy-load the roster the first time the panel is opened.
  const loadRoster = async () => {
    if (rosterStudents.length > 0) return;
    try {
      const res = await fetch('/api/study-hall/roster');
      const data = await res.json();
      if (data.success) {
        setRosterStudents(
          (data.roster || [])
            .map((r: any) => ({ name: (r.studentName || '').trim(), grade: (r.grade || '').toString().trim() }))
            .filter((r: any) => r.name)
        );
      }
    } catch { /* non-fatal */ }
  };

  const handleToggleMore = () => {
    const next = !showMore;
    setShowMore(next);
    if (next) loadRoster();
  };

  // Pick a random student (from the selected grade's roster) or a random teacher
  // (the selected grade's study-hall teachers). Brief shuffle animation for suspense.
  const pickRandom = () => {
    const pool = pickMode === 'teacher'
      ? (GRADE_TEACHERS[grade] || [])
      : rosterStudents.filter(s => s.grade === grade).map(s => s.name);

    if (pool.length === 0) {
      setPickedName('');
      setAddError('');
      setPickedName(pickMode === 'teacher'
        ? `No teachers listed for ${gradeLabel(grade)} yet.`
        : `No ${gradeLabel(grade)} students in the roster yet.`);
      return;
    }

    setPicking(true);
    let ticks = 0;
    const maxTicks = 12;
    const interval = setInterval(() => {
      setPickedName(pool[Math.floor(Math.random() * pool.length)]);
      ticks++;
      if (ticks >= maxTicks) {
        clearInterval(interval);
        // Final pick
        setPickedName(pool[Math.floor(Math.random() * pool.length)]);
        setPicking(false);
      }
    }, 60);
  };

  // Fetch tests for current month
  useEffect(() => {
    fetchTests();
  }, [currentMonth]);

  const fetchTests = async () => {
    setLoading(true);
    try {
      const monthStr = `${currentMonth.year}-${String(currentMonth.month + 1).padStart(2, '0')}`;
      const res = await fetch(`/api/test-calendar?month=${monthStr}`);
      const data = await res.json();
      if (data.success) setTests(data.tests || []);
    } catch {} finally { setLoading(false); }
  };

  // Calendar helpers
  const getDaysInMonth = (year: number, month: number) => new Date(year, month + 1, 0).getDate();
  const getFirstDayOfMonth = (year: number, month: number) => new Date(year, month, 1).getDay();
  const monthNames = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

  const prevMonth = () => {
    setCurrentMonth(prev => prev.month === 0 ? { year: prev.year - 1, month: 11 } : { ...prev, month: prev.month - 1 });
  };
  const nextMonth = () => {
    setCurrentMonth(prev => prev.month === 11 ? { year: prev.year + 1, month: 0 } : { ...prev, month: prev.month + 1 });
  };

  // Get tests for a specific date
  const getTestsForDate = (day: number) => {
    const dateStr = `${currentMonth.year}-${String(currentMonth.month + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    return tests.filter(t => t.testDate === dateStr);
  };

  // Handle day click
  const handleDayClick = (day: number) => {
    const dateStr = `${currentMonth.year}-${String(currentMonth.month + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    const dayOfWeek = new Date(currentMonth.year, currentMonth.month, day).getDay();
    if (dayOfWeek === 0 || dayOfWeek === 6) return; // Can't add tests on weekends

    const dayTests = getTestsForDate(day);
    setSelectedDate(dateStr);
    setSelectedDayTests(dayTests);
    setAddError('');
    setAddWarning('');
    setSuggestedDate('');

    if (dayTests.length >= 2) {
      // Show blocked state with suggestion
      setAddError('This day already has 2 assessments. Choose another day.');
      findNextAvailable(dateStr);
    } else if (dayTests.length === 1) {
      setAddWarning(`There is already 1 assessment on this day (${dayTests[0].teacherName} - ${dayTests[0].subject}). Adding yours will be the 2nd (maximum).`);
    }

    setShowAddModal(true);
  };

  // Open the Add Assessment modal directly (from the button) with a sensible default date:
  // the next weekday that doesn't already have 2 assessments.
  const handleOpenAdd = () => {
    const date = new Date();
    for (let i = 0; i < 21; i++) {
      date.setDate(date.getDate() + (i === 0 ? 1 : 1)); // start from tomorrow
      if (date.getDay() === 0 || date.getDay() === 6) continue;
      const candidate = date.toISOString().split('T')[0];
      if (tests.filter(t => t.testDate === candidate).length < 2) {
        const dayTests = tests.filter(t => t.testDate === candidate);
        setSelectedDate(candidate);
        setSelectedDayTests(dayTests);
        setAddError('');
        setAddWarning(dayTests.length === 1
          ? `There is already 1 assessment on this day. Adding yours will be the 2nd (maximum).`
          : '');
        setSuggestedDate('');
        setShowAddModal(true);
        return;
      }
    }
  };

  const findNextAvailable = async (fromDate: string) => {
    const date = new Date(fromDate + 'T12:00:00');
    for (let i = 1; i <= 14; i++) {
      date.setDate(date.getDate() + 1);
      if (date.getDay() === 0 || date.getDay() === 6) continue;
      const candidate = date.toISOString().split('T')[0];
      const dayTests = tests.filter(t => t.testDate === candidate);
      if (dayTests.length < 2) {
        setSuggestedDate(candidate);
        return;
      }
    }
  };

  const handleSubmit = async () => {
    if (!teacherName || !subject || !selectedDate) return;
    setSubmitting(true);
    setAddError('');

    try {
      const res = await fetch('/api/test-calendar', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ teacherName, subject, testType, testDate: selectedDate }),
      });
      const data = await res.json();

      if (data.success) {
        // Optimistically add to local state immediately (no waiting for refetch)
        const newEntry: TestEntry = {
          entryId: data.entry?.entryId || `temp_${Date.now()}`,
          teacherName,
          subject,
          testType,
          testDate: selectedDate!,
        };
        setTests(prev => [...prev, newEntry]);
        setShowAddModal(false);
        setSubject('');
      } else if (data.blocked) {
        setAddError(data.error);
        if (data.suggestedDate) setSuggestedDate(data.suggestedDate);
      } else {
        setAddError(data.error || 'Failed to add test');
      }
    } catch {
      setAddError('Network error');
    } finally { setSubmitting(false); }
  };

  const handleDelete = async (entryId: string) => {
    // Optimistically remove from local state
    setTests(prev => prev.filter(t => t.entryId !== entryId));
    try {
      await fetch(`/api/test-calendar?entryId=${entryId}`, { method: 'DELETE' });
    } catch {}
  };

  const handleUseSuggested = () => {
    if (suggestedDate) {
      setSelectedDate(suggestedDate);
      setAddError('');
      setAddWarning('');
      setSuggestedDate('');
      // Check if suggested date has 1 test
      const dayTests = tests.filter(t => t.testDate === suggestedDate);
      if (dayTests.length === 1) {
        setAddWarning(`There is 1 assessment on this day. Yours will be the 2nd.`);
      }
    }
  };

  // Render calendar grid
  const daysInMonth = getDaysInMonth(currentMonth.year, currentMonth.month);
  const firstDay = getFirstDayOfMonth(currentMonth.year, currentMonth.month);
  const today = getTodayInSchoolTz();

  return (
    <div className="max-w-md mx-auto px-4 py-5">
      {/* Month header */}
      <div className="flex items-center justify-between mb-3">
        <button onClick={prevMonth} className="w-8 h-8 flex items-center justify-center rounded-full bg-gray-100 text-gray-600 active:bg-gray-200">‹</button>
        <h2 className="text-lg font-bold text-stone-900" style={{ fontFamily: 'var(--font-fredoka), Fredoka, sans-serif' }}>{monthNames[currentMonth.month]} {currentMonth.year}</h2>
        <button onClick={nextMonth} className="w-8 h-8 flex items-center justify-center rounded-full bg-gray-100 text-gray-600 active:bg-gray-200">›</button>
      </div>

      {/* Add button + hint — the primary way to add an assessment (tapping a day also works) */}
      <button
        onClick={handleOpenAdd}
        className="w-full mb-2 py-3 bg-[#0065a3] text-white rounded-xl text-sm font-bold active:scale-[0.98] transition-transform flex items-center justify-center gap-2"
      >
        <span className="text-lg leading-none">+</span> Add Assessment
      </button>
      <p className="text-center text-[10px] text-gray-400 mb-4">or tap any weekday on the calendar</p>

      {/* Day headers */}
      <div className="grid grid-cols-7 gap-1 mb-1">
        {['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map(d => (
          <div key={d} className="text-[10px] font-medium text-gray-400 text-center py-1">{d}</div>
        ))}
      </div>

      {/* Calendar grid */}
      <div className="grid grid-cols-7 gap-1">
        {/* Empty cells for days before month starts */}
        {Array.from({ length: firstDay }).map((_, i) => (
          <div key={`empty-${i}`} className="aspect-square" />
        ))}

        {/* Day cells */}
        {Array.from({ length: daysInMonth }).map((_, i) => {
          const day = i + 1;
          const dateStr = `${currentMonth.year}-${String(currentMonth.month + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
          const dayTests = getTestsForDate(day);
          const count = dayTests.length;
          const isToday = dateStr === today;
          const dayOfWeek = new Date(currentMonth.year, currentMonth.month, day).getDay();
          const isWeekend = dayOfWeek === 0 || dayOfWeek === 6;

          return (
            <button
              key={day}
              onClick={() => !isWeekend && handleDayClick(day)}
              disabled={isWeekend}
              className={`aspect-square rounded-lg flex flex-col items-center justify-center relative transition-colors
                ${isWeekend ? 'bg-gray-50 text-gray-300 cursor-default' : 'hover:bg-gray-100 active:scale-95 cursor-pointer'}
                ${isToday ? 'ring-2 ring-[#0065a3]' : ''}
                ${count === 0 ? '' : count === 1 ? 'bg-amber-50' : 'bg-red-50'}
              `}
            >
              <span className={`text-xs font-medium ${isToday ? 'text-[#0065a3] font-bold' : isWeekend ? 'text-gray-300' : 'text-gray-700'}`}>{day}</span>
              {/* Indicators */}
              {count > 0 && (
                <div className="flex gap-0.5 mt-0.5">
                  {count >= 1 && <div className="w-1.5 h-1.5 rounded-full bg-amber-500" />}
                  {count >= 2 && <div className="w-1.5 h-1.5 rounded-full bg-red-500" />}
                </div>
              )}
            </button>
          );
        })}
      </div>

      {/* Legend */}
      <div className="flex items-center justify-center gap-4 mt-4 text-[10px] text-gray-500">
        <div className="flex items-center gap-1"><div className="w-2 h-2 rounded-full bg-gray-200" /> 0 tests</div>
        <div className="flex items-center gap-1"><div className="w-2 h-2 rounded-full bg-amber-500" /> 1 test</div>
        <div className="flex items-center gap-1"><div className="w-2 h-2 rounded-full bg-red-500" /> 2 tests (max)</div>
      </div>

      {/* Upcoming tests list for this month */}
      {tests.length > 0 && (
        <div className="mt-5">
          <h3 className="text-xs font-bold text-stone-700 mb-2">This Month&apos;s Assessments</h3>
          <div className="space-y-1.5">
            {tests.sort((a, b) => a.testDate.localeCompare(b.testDate)).map(test => (
              <div key={test.entryId} className="flex items-center gap-2 p-2.5 bg-white rounded-xl border border-stone-200/60 shadow-sm">
                <div className={`w-2 h-full min-h-[32px] rounded-full shrink-0 ${test.testType === 'summative' ? 'bg-red-400' : 'bg-blue-400'}`} />
                <div className="flex-1 min-w-0">
                  <p className="text-xs font-medium text-gray-800 truncate">{test.subject}</p>
                  <p className="text-[10px] text-gray-400">{test.teacherName} · {new Date(test.testDate + 'T12:00:00').toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' })}</p>
                </div>
                <span className={`text-[9px] px-1.5 py-0.5 rounded-full font-medium ${test.testType === 'summative' ? 'bg-red-100 text-red-700' : 'bg-blue-100 text-blue-700'}`}>
                  {test.testType === 'summative' ? 'Sum' : 'Form'}
                </span>
                <button onClick={() => handleDelete(test.entryId)} className="text-gray-300 hover:text-red-400 text-sm shrink-0">✕</button>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Add Test Modal */}
      {showAddModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center px-4 bg-black/40" onClick={() => setShowAddModal(false)}>
          <div className="bg-white w-full max-w-sm rounded-2xl p-5" onClick={e => e.stopPropagation()}>
            <div className="flex items-center justify-between mb-4">
              <h3 className="text-base font-bold text-[#0065a3]">Add Assessment</h3>
              <button onClick={() => setShowAddModal(false)} className="text-gray-400">✕</button>
            </div>

            {/* Date display */}
            <div className="mb-3 p-2.5 bg-gray-50 rounded-xl text-center">
              <span className="text-sm font-medium text-gray-700">
                {selectedDate && new Date(selectedDate + 'T12:00:00').toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' })}
              </span>
            </div>

            {/* Error / Warning */}
            {addError && (
              <div className="mb-3 p-3 bg-red-50 border border-red-200 rounded-xl">
                <p className="text-xs text-red-700 font-medium">{addError}</p>
                {suggestedDate && (
                  <button onClick={handleUseSuggested} className="mt-2 text-xs text-[#0065a3] font-bold underline">
                    Use {new Date(suggestedDate + 'T12:00:00').toLocaleDateString('en-US', { weekday: 'long', month: 'short', day: 'numeric' })} instead →
                  </button>
                )}
              </div>
            )}
            {addWarning && !addError && (
              <div className="mb-3 p-3 bg-amber-50 border border-amber-200 rounded-xl">
                <p className="text-xs text-amber-700">{addWarning}</p>
              </div>
            )}

            {/* Existing tests on this day */}
            {selectedDayTests.length > 0 && !addError && (
              <div className="mb-3">
                <p className="text-[10px] text-gray-500 mb-1">Already scheduled:</p>
                {selectedDayTests.map(t => (
                  <div key={t.entryId} className="text-xs text-gray-600 pl-2 border-l-2 border-amber-300 mb-1">
                    {t.teacherName} — {t.subject} ({t.testType})
                  </div>
                ))}
              </div>
            )}

            {/* Form (hidden when blocked) */}
            {(!addError || suggestedDate) && (
              <>
                <div className="space-y-3">
                  {/* Teacher */}
                  <div>
                    <label className="block text-[10px] font-medium text-gray-600 mb-1">Grade</label>
                    <select value={grade} onChange={(e) => handleGradeChange(e.target.value)}
                      className="w-full px-3 py-2.5 border border-gray-200 rounded-xl text-sm bg-white focus:ring-2 focus:ring-[#0065a3]">
                      {GRADES.map(g => <option key={g} value={g}>{gradeLabel(g)}</option>)}
                    </select>
                  </div>
                  <div>
                    <label className="block text-[10px] font-medium text-gray-600 mb-1">Your Name</label>
                    <select value={teacherName} onChange={(e) => setTeacherName(e.target.value)}
                      className="w-full px-3 py-2.5 border border-gray-200 rounded-xl text-sm bg-white focus:ring-2 focus:ring-[#0065a3]">
                      <option value="">Select...</option>
                      {teachersForGrade(grade).map(t => <option key={t} value={t}>{t}</option>)}
                    </select>
                  </div>

                  {/* Subject */}
                  <div>
                    <label className="block text-[10px] font-medium text-gray-600 mb-1">Subject / Test Name</label>
                    <input type="text" value={subject} onChange={(e) => setSubject(e.target.value)}
                      placeholder="e.g., Unit 3 Test, Midterm Exam"
                      className="w-full px-3 py-2.5 border border-gray-200 rounded-xl text-sm focus:ring-2 focus:ring-[#0065a3]" />
                  </div>

                  {/* Type */}
                  <div>
                    <label className="block text-[10px] font-medium text-gray-600 mb-1">Assessment Type</label>
                    <div className="flex gap-2">
                      <button onClick={() => setTestType('summative')}
                        className={`flex-1 py-2 rounded-xl text-xs font-medium transition-colors ${testType === 'summative' ? 'bg-red-100 text-red-700 border-2 border-red-300' : 'bg-gray-50 text-gray-500 border border-gray-200'}`}>
                        Summative
                      </button>
                      <button onClick={() => setTestType('formative')}
                        className={`flex-1 py-2 rounded-xl text-xs font-medium transition-colors ${testType === 'formative' ? 'bg-blue-100 text-blue-700 border-2 border-blue-300' : 'bg-gray-50 text-gray-500 border border-gray-200'}`}>
                        Formative
                      </button>
                    </div>
                  </div>
                </div>

                <button onClick={handleSubmit} disabled={!teacherName || !subject || submitting || !!addError}
                  className="w-full mt-4 py-3 bg-[#0065a3] text-white rounded-xl text-sm font-bold disabled:opacity-50 active:scale-[0.98] transition-transform">
                  {submitting ? 'Adding...' : 'Add to Calendar'}
                </button>
              </>
            )}
          </div>
        </div>
      )}

      {/* ===== Hidden extras: revealed by the "More" button ===== */}
      <div className="mt-8 pt-4 border-t border-stone-200/60">
        <button
          onClick={handleToggleMore}
          className="w-full flex items-center justify-center gap-1.5 text-xs text-gray-400 hover:text-gray-600 py-2"
        >
          {showMore ? 'Hide' : 'More'}
          <svg className={`w-3.5 h-3.5 transition-transform ${showMore ? 'rotate-180' : ''}`} fill="none" stroke="currentColor" strokeWidth={2} viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" d="M19 9l-7 7-7-7" />
          </svg>
        </button>

        {showMore && (
          <div className="mt-3 bg-white rounded-2xl p-4 border border-stone-200/60 shadow-sm">
            <h3 className="text-sm font-bold text-[#0065a3] mb-1">🎲 Random Name Selector</h3>
            <p className="text-[11px] text-gray-500 mb-3">Pick a random {pickMode} from {gradeLabel(grade)}.</p>

            {/* Student / Teacher toggle */}
            <div className="flex gap-2 mb-3">
              <button
                onClick={() => { setPickMode('student'); setPickedName(''); }}
                className={`flex-1 py-2 rounded-xl text-xs font-medium transition-colors ${pickMode === 'student' ? 'bg-[#0065a3] text-white' : 'bg-gray-50 text-gray-500 border border-gray-200'}`}
              >
                Student
              </button>
              <button
                onClick={() => { setPickMode('teacher'); setPickedName(''); }}
                className={`flex-1 py-2 rounded-xl text-xs font-medium transition-colors ${pickMode === 'teacher' ? 'bg-[#0065a3] text-white' : 'bg-gray-50 text-gray-500 border border-gray-200'}`}
              >
                Teacher
              </button>
            </div>

            {/* Result */}
            <div className="min-h-[64px] flex items-center justify-center bg-gradient-to-b from-amber-50 to-white rounded-xl border border-amber-100 mb-3 px-3">
              {pickedName ? (
                <span className={`text-center font-bold ${picking ? 'text-gray-400 text-base' : 'text-[#0065a3] text-xl'} transition-all`}>
                  {pickedName}
                </span>
              ) : (
                <span className="text-xs text-gray-400">Tap "Pick Random" to choose</span>
              )}
            </div>

            <button
              onClick={pickRandom}
              disabled={picking}
              className="w-full py-3 bg-[#FFC72C] text-[#0065a3] rounded-xl text-sm font-bold active:scale-[0.98] transition-transform disabled:opacity-60"
            >
              {picking ? 'Picking…' : '🎲 Pick Random'}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
