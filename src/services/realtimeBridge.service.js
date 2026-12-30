// Relay only invalidation identifiers; message content stays in the database.
export function createRealtimeBridge({ publisher, subscriber, channel, instanceId, deliver, onError }) {
  let startPromise;
  let stopped = false;

  subscriber.on("error", onError);
  subscriber.on("message", (receivedChannel, raw) => {
    if (receivedChannel !== channel || stopped) return;
    try {
      const event = JSON.parse(raw);
      if (event.source === instanceId || !event.businessId || event.event !== "message.updated") return;
      deliver(event.businessId, event.event, event.data || {});
    } catch {
      // Ignore malformed messages from the shared channel.
    }
  });

  return {
    start() {
      if (startPromise || stopped) return startPromise;
      try {
        startPromise = Promise.resolve(subscriber.subscribe(channel)).catch((error) => {
          startPromise = undefined;
          onError(error);
        });
      } catch (error) {
        onError(error);
      }
      return startPromise;
    },
    publish(businessId, event, data) {
      if (stopped || event !== "message.updated") return;
      const packet = JSON.stringify({
        source: instanceId,
        businessId: String(businessId),
        event,
        data: {
          customerId: data.customerId,
          messageId: data.messageId,
          action: data.action,
        },
      });
      try {
        Promise.resolve(publisher.publish(channel, packet)).catch(onError);
      } catch (error) {
        onError(error);
      }
    },
    stop() {
      stopped = true;
      subscriber.disconnect();
    },
  };
}
