package dev.wefter.bridge

import java.io.File
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Before
import org.junit.Test

class EventInboxTest {
    private val file: File = File.createTempFile("wefter-events", ".json").also { it.delete() }

    @Before fun start() = EventInbox.open(file)

    @After
    fun clean() {
        EventInbox.setListener(null)
        file.delete()
    }

    private fun event(n: Int) = JSONObject().put("n", n)
    private fun taken(name: String) = EventInbox.take(name).let { a -> (0 until a.length()).map { a.getJSONObject(it).getInt("n") } }

    @Test
    fun `an event waits until it is taken, once`() {
        EventInbox.hold("tap", event(1))
        EventInbox.hold("tap", event(2))
        assertEquals(listOf(1, 2), taken("tap"))
        assertEquals(emptyList<Int>(), taken("tap"))
        assertFalse("nothing is written without persist", file.exists())
    }

    @Test
    fun `a persisted event survives the process and others don't`() {
        EventInbox.hold("reply", event(1), persist = true)
        EventInbox.hold("reply", event(2))
        EventInbox.open(file)
        EventInbox.hold("reply", event(3), persist = true)
        assertEquals(listOf(1, 3), taken("reply"))
        assertFalse("the file goes once its events are taken", file.exists())
        EventInbox.open(file)
        assertEquals(emptyList<Int>(), taken("reply"))
    }

    @Test
    fun `only the newest 20 of a name are kept`() {
        for (n in 1..25) EventInbox.hold("reply", event(n), persist = true)
        EventInbox.open(file)
        assertEquals((6..25).toList(), taken("reply"))
    }

    @Test
    fun `events older than a week and broken files are forgotten`() {
        val old = System.currentTimeMillis() - 8 * 24 * 3_600_000L
        file.writeText("""{"reply":[{"at":$old,"data":{"n":1}},{"at":${System.currentTimeMillis()},"data":{"n":2}}]}""")
        EventInbox.open(file)
        assertEquals(listOf(2), taken("reply"))

        file.writeText("not json")
        EventInbox.open(file)
        EventInbox.hold("reply", event(3), persist = true)
        assertEquals(listOf(3), taken("reply"))
    }

    @Test
    fun `the listener hears of every event`() {
        val names = ArrayList<String>()
        EventInbox.setListener { names.add(it) }
        EventInbox.hold("tap", event(1))
        EventInbox.hold("reply", event(2), persist = true)
        assertEquals(listOf("tap", "reply"), names)
    }
}
