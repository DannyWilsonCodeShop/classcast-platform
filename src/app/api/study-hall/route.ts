import { NextRequest, NextResponse } from 'next/server';
import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { isValidDateStr } from '@/lib/studyHallDates';
import { createReservation, updateReservation, deleteReservation, isLockId, LOCK_PREFIX } from '@/lib/studyHallReservations';
import { DynamoDBDocumentClient, ScanCommand } from '@aws-sdk/lib-dynamodb';

const client = new DynamoDBClient({ region: 'us-east-1' });
const docClient = DynamoDBDocumentClient.from(client);

const PULLOUTS_TABLE = 'classcast-study-hall-pullouts';
const ROSTER_TABLE = 'classcast-study-hall-roster';
const USERS_TABLE = 'classcast-users';

// GET: Fetch pullout requests for a specific date (or all)
export async function GET(request: NextRequest) {
  try {
    const { searchParams } = new URL(request.url);
    const date = searchParams.get('date'); // YYYY-MM-DD
    const requestedBy = searchParams.get('requestedBy'); // instructor userId
    const teamId = searchParams.get('teamId'); // filter by team

    // Lock items (one per student per date, see studyHallReservations.ts) share this table: never list them.
    let filterExpression = 'NOT begins_with(pulloutId, :lock)';
    const expressionValues: any = { ':lock': LOCK_PREFIX };

    if (date) {
      filterExpression = `${filterExpression} AND pulloutDate = :date`;
      expressionValues[':date'] = date;
    }
    if (requestedBy) {
      filterExpression = `${filterExpression} AND requestedBy = :requestedBy`;
      expressionValues[':requestedBy'] = requestedBy;
    }
    if (teamId) {
      filterExpression = `${filterExpression} AND teamId = :teamId`;
      expressionValues[':teamId'] = teamId;
    }

    const pulloutItems: any[] = [];
    let startKey: Record<string, any> | undefined;
    do {
      const page: any = await docClient.send(new ScanCommand({
        TableName: PULLOUTS_TABLE,
        FilterExpression: filterExpression,
        ExpressionAttributeValues: expressionValues,
        ExclusiveStartKey: startKey,
      }));
      pulloutItems.push(...(page.Items || []));
      startKey = page.LastEvaluatedKey;
    } while (startKey);
    const result = { Items: pulloutItems.filter(i => !isLockId(i.pulloutId)) };

    // Enrich with roster data (homeroom, study hall teacher)
    const rosterResult = await docClient.send(new ScanCommand({ TableName: ROSTER_TABLE }));
    const rosterItems = rosterResult.Items || [];
    
    // Build exact match map
    const rosterMap = new Map(rosterItems.map((r: any) => [r.studentName?.toLowerCase().trim(), r]));

    const enrichedPullouts = (result.Items || []).map((pullout: any) => {
      const name = pullout.studentName?.toLowerCase().trim();
      
      // Try exact match first
      let rosterEntry = rosterMap.get(name);
      
      // If no exact match, try partial match (e.g., "Iker" matches "Iker Soto Perez")
      if (!rosterEntry && name) {
        rosterEntry = rosterItems.find((r: any) => {
          const rosterName = r.studentName?.toLowerCase().trim() || '';
          return rosterName.includes(name) || name.includes(rosterName) ||
                 rosterName.split(' ').some((part: string) => part === name) ||
                 name.split(' ').some((part: string) => rosterName.includes(part) && part.length > 2);
        });
      }

      return {
        ...pullout,
        homeroom: rosterEntry?.homeroom || 'Unassigned',
        studyHallTeacher: rosterEntry?.studyHallTeacher || 'Unassigned',
      };
    });

    return NextResponse.json({ success: true, pullouts: enrichedPullouts });
  } catch (error) {
    console.error('Error fetching pullouts:', error);
    return NextResponse.json({ success: false, error: 'Failed to fetch pullouts' }, { status: 500 });
  }
}

// POST: Create a pullout request
export async function POST(request: NextRequest) {
  try {
    const { studentName, studentId, pulloutDate, requestedBy, requestedByName, reason, teamId } = await request.json();

    if (!studentName || !requestedBy) {
      return NextResponse.json({ success: false, error: 'studentName and requestedBy are required' }, { status: 400 });
    }
    // No default date: the teacher must choose one (YYYY-MM-DD).
    if (!pulloutDate) {
      return NextResponse.json({ success: false, error: 'pulloutDate is required. Choose the date you want to pull students out.' }, { status: 400 });
    }
    if (!isValidDateStr(pulloutDate)) {
      return NextResponse.json({ success: false, error: 'pulloutDate must be a valid date in YYYY-MM-DD format' }, { status: 400 });
    }

    // One reservation per student per date across all teachers: checked and written atomically.
    const result = await createReservation(docClient, { studentName, studentId, pulloutDate, requestedBy, requestedByName, reason, teamId });
    if (!result.ok) {
      return NextResponse.json({ success: false, error: result.message, conflicts: result.conflicts, conflict: result.conflicts[result.conflicts.length - 1] }, { status: 409 });
    }
    return NextResponse.json({
      success: true,
      pullout: result.pullout,
      bumped: result.bumped,
      originalDate: result.originalDate,
      conflicts: result.conflicts,
      message: result.message,
    }, { status: 201 });
  } catch (error) {
    console.error('Error creating pullout:', error);
    return NextResponse.json({ success: false, error: 'Failed to create pullout request' }, { status: 500 });
  }
}

// PUT: Edit a pullout (change date and/or student). Same one-per-student-per-day rule; conflicts are blocked with 409.
export async function PUT(request: NextRequest) {
  try {
    const { pulloutId, pulloutDate, studentName, studentId } = await request.json();
    if (!pulloutId) {
      return NextResponse.json({ success: false, error: 'pulloutId is required' }, { status: 400 });
    }
    if (pulloutDate !== undefined && !isValidDateStr(pulloutDate)) {
      return NextResponse.json({ success: false, error: 'pulloutDate must be a valid date in YYYY-MM-DD format' }, { status: 400 });
    }
    if (studentName !== undefined && !String(studentName).trim()) {
      return NextResponse.json({ success: false, error: 'studentName cannot be empty' }, { status: 400 });
    }
    const result = await updateReservation(docClient, { pulloutId, pulloutDate, studentName, studentId });
    if (!result.ok) {
      return NextResponse.json({ success: false, error: result.message, conflict: result.conflict }, { status: result.notFound ? 404 : 409 });
    }
    return NextResponse.json({ success: true, pullout: result.pullout });
  } catch (error) {
    console.error('Error updating pullout:', error);
    return NextResponse.json({ success: false, error: 'Failed to update pullout' }, { status: 500 });
  }
}

// DELETE: Remove a pullout request (and release its per-student-per-date lock)
export async function DELETE(request: NextRequest) {
  try {
    const { searchParams } = new URL(request.url);
    const pulloutId = searchParams.get('pulloutId');
    if (!pulloutId) {
      return NextResponse.json({ success: false, error: 'pulloutId is required' }, { status: 400 });
    }
    await deleteReservation(docClient, pulloutId);
    return NextResponse.json({ success: true });
  } catch (error) {
    console.error('Error deleting pullout:', error);
    return NextResponse.json({ success: false, error: 'Failed to delete pullout' }, { status: 500 });
  }
}
