export interface PushSubscriptionInput {
  endpoint: string;
  keys: {
    p256dh: string;
    auth: string;
  };
  deviceName?: string;
}

export interface PushSubscriptionSummary {
  id: string;
  sessionId: string | null;
  endpointHost: string;
  deviceName: string;
  enabled: boolean;
  lastSuccessAt: number | null;
  lastError: string | null;
  failureCount: number;
  createdAt: number;
  updatedAt: number;
}

export interface PushTestDeliveryResult {
  subscriptionId: string;
  endpointHost: string;
  ok: boolean;
  statusCode?: number;
  error?: string;
  removed?: boolean;
}

export interface PushTestResponse {
  scheduled: boolean;
  delaySeconds: number;
  sentAt: number;
  totalSubscriptions: number;
  results?: PushTestDeliveryResult[];
}

export interface WebPushServiceLike {
  getPublicKey(): Promise<string>;
  upsertSubscription(
    input: PushSubscriptionInput,
    sessionId: string | null,
  ): Promise<PushSubscriptionSummary>;
  listSubscriptions(): Promise<PushSubscriptionSummary[]>;
  deleteSubscription(id: string): Promise<boolean>;
  sendTestNotification(options: {
    subscriptionId?: string;
    title?: string;
    body?: string;
    delaySeconds?: number;
  }): Promise<PushTestResponse>;
}
