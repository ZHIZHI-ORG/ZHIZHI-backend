import assert from 'assert';
import { normalizeBirthTimeForBazi } from '../src/services/trueSolarTimeService';
import { ValidationError } from '../src/utils/errors';

function testUrumqiCrossesPreviousDay() {
  const result = normalizeBirthTimeForBazi({
    year: 1995,
    month: 11,
    day: 5,
    hour: 0,
    minute: 10,
    timezone: 'Asia/Shanghai',
    latitude: 43.8256,
    longitude: 87.6168,
  });

  assert.strictEqual(result.timeBasis, 'true_solar_time');
  assert.strictEqual(result.corrected.year, 1995);
  assert.strictEqual(result.corrected.month, 11);
  assert.strictEqual(result.corrected.day, 4);
  assert.strictEqual(result.crossedDayBoundary, true);
  assert(result.correctionMinutes < -100);
}

function testBeijingStaysSameHourAroundNoon() {
  const result = normalizeBirthTimeForBazi({
    year: 1995,
    month: 11,
    day: 5,
    hour: 12,
    minute: 0,
    timezone: 'Asia/Shanghai',
    latitude: 39.9042,
    longitude: 116.4074,
  });

  assert.strictEqual(result.timeBasis, 'true_solar_time');
  assert.strictEqual(result.corrected.day, 5);
  assert(Math.abs(result.correctionMinutes) <= 15);
  assert.strictEqual(result.crossedDayBoundary, false);
}

function testFallsBackToStandardTimeWithoutCoordinates() {
  const result = normalizeBirthTimeForBazi({
    year: 1995,
    month: 11,
    day: 5,
    hour: 22,
    minute: 30,
    timezone: 'Asia/Shanghai',
  });

  assert.strictEqual(result.timeBasis, 'standard_time');
  assert.deepStrictEqual(result.corrected, {
    year: 1995,
    month: 11,
    day: 5,
    hour: 22,
    minute: 30,
  });
  assert.strictEqual(result.correctionMinutes, 0);
}

function testLondonWinterZeroOffsetIsNotTreatedAsUtcPlus8() {
  const result = normalizeBirthTimeForBazi({
    year: 1995,
    month: 1,
    day: 15,
    hour: 12,
    minute: 0,
    timezone: 'Europe/London',
    latitude: 51.5074,
    longitude: -0.1278,
  });

  assert.strictEqual(result.timeBasis, 'true_solar_time');
  assert.strictEqual(result.timezoneOffsetHours, 0);
  assert.strictEqual(result.standardMeridian, 0);
  assert.strictEqual(result.corrected.hour, 11);
  assert(Math.abs(result.correctionMinutes) <= 20, `Expected small correction in London winter, got ${result.correctionMinutes}`);
}

function testLondonSummerDstUsesUtcPlus1() {
  const result = normalizeBirthTimeForBazi({
    year: 1995,
    month: 7,
    day: 15,
    hour: 12,
    minute: 0,
    timezone: 'Europe/London',
    latitude: 51.5074,
    longitude: -0.1278,
  });

  assert.strictEqual(result.timezoneOffsetHours, 1);
  assert.strictEqual(result.standardMeridian, 15);
  assert(result.correctionMinutes < -55 && result.correctionMinutes > -75);
}

function testNewYorkSpringForwardDstTransitionUsesExactBirthInstant() {
  const beforeSpringForward = normalizeBirthTimeForBazi({
    year: 2026,
    month: 3,
    day: 8,
    hour: 1,
    minute: 30,
    timezone: 'America/New_York',
    latitude: 40.7128,
    longitude: -74.006,
  });
  const afterSpringForward = normalizeBirthTimeForBazi({
    year: 2026,
    month: 3,
    day: 8,
    hour: 3,
    minute: 30,
    timezone: 'America/New_York',
    latitude: 40.7128,
    longitude: -74.006,
  });

  assert.strictEqual(beforeSpringForward.timezoneOffsetHours, -5);
  assert.strictEqual(beforeSpringForward.standardMeridian, -75);
  assert.strictEqual(afterSpringForward.timezoneOffsetHours, -4);
  assert.strictEqual(afterSpringForward.standardMeridian, -60);
  assert.strictEqual(beforeSpringForward.correctionMinutes - afterSpringForward.correctionMinutes, 60);
}

function testLosAngelesFallBackDayAndEveningOffset() {
  const beforeFallBack = normalizeBirthTimeForBazi({
    year: 2026,
    month: 11,
    day: 1,
    hour: 0,
    minute: 30,
    timezone: 'America/Los_Angeles',
    latitude: 34.0522,
    longitude: -118.2437,
  });
  const eveningAfterFallBack = normalizeBirthTimeForBazi({
    year: 2026,
    month: 11,
    day: 1,
    hour: 20,
    minute: 30,
    timezone: 'America/Los_Angeles',
    latitude: 34.0522,
    longitude: -118.2437,
  });

  assert.strictEqual(beforeFallBack.timezoneOffsetHours, -7);
  assert.strictEqual(beforeFallBack.standardMeridian, -105);
  assert.strictEqual(eveningAfterFallBack.timezoneOffsetHours, -8);
  assert.strictEqual(eveningAfterFallBack.standardMeridian, -120);
}

function testInvalidTimezoneThrowsValidationError() {
  assert.throws(
    () =>
      normalizeBirthTimeForBazi({
        year: 1995,
        month: 11,
        day: 5,
        hour: 12,
        minute: 0,
        timezone: 'Mars/Olympus_Mons',
        latitude: 39.9042,
        longitude: 116.4074,
      }),
    (error: unknown) => error instanceof ValidationError && error.statusCode === 400,
  );
}

testUrumqiCrossesPreviousDay();
testBeijingStaysSameHourAroundNoon();
testFallsBackToStandardTimeWithoutCoordinates();
testLondonWinterZeroOffsetIsNotTreatedAsUtcPlus8();
testLondonSummerDstUsesUtcPlus1();
testNewYorkSpringForwardDstTransitionUsesExactBirthInstant();
testLosAngelesFallBackDayAndEveningOffset();
testInvalidTimezoneThrowsValidationError();

console.log('trueSolarTimeService.test.ts passed');
