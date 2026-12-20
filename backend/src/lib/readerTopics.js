import { inArray } from 'drizzle-orm'
import { settings } from '../db/schema.js'

/**
 * The MQTT topics the crossing detector listens on: the reader settings (`mqtt_topic_main`,
 * `mqtt_topic_finish`), the same ones the MQTT client subscribes to. The event's
 * `rfid_topic_*` columns are not used. Race start and the reload after a restart both read
 * them here, so a restarted host keeps a separate-readers race on the same finish topic.
 */
export async function readerTopics(db) {
  const rows = await db.select().from(settings)
    .where(inArray(settings.key, ['mqtt_topic_main', 'mqtt_topic_finish']))
  const value = (key) => rows.find((r) => r.key === key)?.value
  return {
    rfidTopicMain: value('mqtt_topic_main') ?? 'leszyrun',
    rfidTopicFinish: value('mqtt_topic_finish') ?? 'leszyrun/finish',
  }
}
