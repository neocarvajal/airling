package com.airling.mobile

import android.animation.ValueAnimator
import android.content.Context
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.Path
import android.util.AttributeSet
import android.view.MotionEvent
import android.view.VelocityTracker
import android.view.View
import android.view.animation.DecelerateInterpolator
import kotlin.math.abs

class GestureLaunchView @JvmOverloads constructor(
    context: Context,
    attrs: AttributeSet? = null,
    defStyleAttr: Int = 0
) : View(context, attrs, defStyleAttr) {
    var onLaunch: (() -> Unit)? = null
    private val paint = Paint(Paint.ANTI_ALIAS_FLAG)
    private var downY = 0f
    private var downX = 0f
    private var dragY = 0f
    private var launched = false
    private var animationProgress = 0f
    private var velocityTracker: VelocityTracker? = null

    init { isClickable = true }

    override fun onDraw(canvas: Canvas) {
        super.onDraw(canvas)
        val centerX = width / 2f
        val baseY = height * .72f
        val lift = if (launched) animationProgress * height * .62f else abs(dragY).coerceAtMost(height * .48f)
        val alpha = if (launched) (255 * (1f - animationProgress)).toInt().coerceIn(0, 255) else 255
        paint.color = 0xFF55E6DF.toInt()
        paint.alpha = alpha
        paint.style = Paint.Style.STROKE
        paint.strokeWidth = 3f
        val path = Path().apply {
            moveTo(centerX, baseY + 24f)
            cubicTo(centerX - 18f, baseY - lift * .35f, centerX + 20f, baseY - lift * .7f, centerX, baseY - lift - 12f)
        }
        canvas.drawPath(path, paint)
        paint.style = Paint.Style.FILL
        canvas.drawCircle(centerX, baseY - lift, 25f + (if (launched) 12f * animationProgress else lift / 20f), paint)
        paint.color = 0xFF0B1020.toInt()
        canvas.drawRoundRect(centerX - 11f, baseY - lift - 11f, centerX + 11f, baseY - lift + 11f, 5f, 5f, paint)
        paint.color = 0xFFF3F6FF.toInt()
        paint.textAlign = Paint.Align.CENTER
        paint.textSize = 13f
        paint.alpha = 255
        canvas.drawText(if (launched) "SENT TO YOUR PC" else "SWIPE UP OR TAP TO SEND", centerX, height - 13f, paint)
    }

    override fun onTouchEvent(event: MotionEvent): Boolean {
        when (event.actionMasked) {
            MotionEvent.ACTION_DOWN -> {
                velocityTracker?.recycle()
                velocityTracker = VelocityTracker.obtain().also { it.addMovement(event) }
                downY = event.y
                downX = event.x
                dragY = 0f
                launched = false
                invalidate()
                return true
            }
            MotionEvent.ACTION_MOVE -> {
                velocityTracker?.addMovement(event)
                dragY = (event.y - downY).coerceAtMost(0f)
                invalidate()
                return true
            }
            MotionEvent.ACTION_UP -> {
                velocityTracker?.addMovement(event)
                velocityTracker?.computeCurrentVelocity(1000)
                val upwardVelocity = -(velocityTracker?.yVelocity ?: 0f)
                val upwardDistance = downY - event.y
                velocityTracker?.recycle()
                velocityTracker = null
                val minimumDistance = 36f * resources.displayMetrics.density
                val deliberateSwipe = upwardDistance >= height * .18f
                val quickSwipe = upwardDistance >= minimumDistance && upwardVelocity >= 500f
                if (deliberateSwipe || quickSwipe) {
                    launch()
                } else {
                    dragY = 0f
                    invalidate()
                    val tapSlop = 12f * resources.displayMetrics.density
                    if (abs(event.y - downY) < tapSlop && abs(event.x - downX) < tapSlop) performClick()
                }
                return true
            }
            MotionEvent.ACTION_CANCEL -> {
                velocityTracker?.recycle()
                velocityTracker = null
                dragY = 0f
                invalidate()
                return true
            }
        }
        return super.onTouchEvent(event)
    }

    override fun performClick(): Boolean {
        super.performClick()
        return true
    }

    private fun launch() {
        if (launched) return
        launched = true
        ValueAnimator.ofFloat(0f, 1f).apply {
            duration = 420
            interpolator = DecelerateInterpolator()
            addUpdateListener {
                animationProgress = it.animatedValue as Float
                invalidate()
            }
            start()
        }
        postDelayed({ onLaunch?.invoke() }, 180)
    }
}
