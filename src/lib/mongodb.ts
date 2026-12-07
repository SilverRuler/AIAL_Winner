import { MongoClient } from 'mongodb';
import { withTicketLedger } from './ticketLedger';

const uri = process.env.MONGODB_URI;
const options = {
  serverSelectionTimeoutMS: 5000,
  connectTimeoutMS: 10000,
  maxPoolSize: 10,
  // 12-03: 연결을 몇 개 미리 열어 둔다 (0 이면 유휴 연결이 닫혀 매번 Atlas TLS 연결부터 다시 맺느라 작은 조회도 100~200ms)
  minPoolSize: 3,
  maxIdleTimeMS: 300000,
};

let client: MongoClient | null = null;
let clientPromise: Promise<MongoClient> | null = null;

declare global {
  // eslint-disable-next-line no-var
  var _mongoClientPromiseAIAL: Promise<MongoClient> | undefined;
}

if (uri) {
  // Vercel 서버리스 및 로컬 환경 모두에서 연결 풀(Connection Pool) 전역 재사용
  if (!global._mongoClientPromiseAIAL) {
    client = new MongoClient(uri, options);
    global._mongoClientPromiseAIAL = client.connect();
  }
  clientPromise = global._mongoClientPromiseAIAL;
}

export async function getDatabase() {
  if (!uri || !clientPromise) {
    return null;
  }
  try {
    const connectedClient = await clientPromise;
    const dbName = process.env.MONGODB_DB_NAME || 'aial_winner';
    // 🔔 12-07: 가챠권 변동을 출처와 함께 ticket_ledger 에 자동 기록
    return withTicketLedger(connectedClient.db(dbName));
  } catch (error) {
    console.error('Failed to connect to MongoDB Atlas:', error);
    return null;
  }
}

export default clientPromise;
